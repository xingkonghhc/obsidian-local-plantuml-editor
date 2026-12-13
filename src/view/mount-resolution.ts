/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 实现挂载期的快照认领、跨 ownerKey 迁移/克隆与同步采纳，并给出唯一的 mount 调度谓词。
 */

import {
  countLines,
  hasSvgForSource,
  sameSource,
  type BlockRegistry,
  type BlockSnapshot,
} from './state';

/** 一次挂载认领的动作；写入 block:remount 日志 */
export type MountAction = 'exact' | 'migrate' | 'clone' | 'new';

/** 一次挂载认领的结果；snapshot 已对齐 sourcePath/lineStart */
export interface MountResolution {
  ownerKey: string;
  snapshot: BlockSnapshot;
  /** 是否已拿到「对应当前源码」的 SVG（可直接同帧呈现） */
  adopted: boolean;
  action: MountAction;
  /** 由旧键迁移而来（旧键已删除）时的旧键 */
  migratedFrom?: string;
  /** 旧键仍忙时克隆来源；旧键保留，避免其子视图丢失快照 */
  clonedFrom?: string;
  /** 本次是否新建了快照 */
  created: boolean;
}

/** 认领挂载所需的输入 */
export interface ResolveMountInput {
  ownerKey: string;
  sourcePath: string;
  /** 当前围栏内源码（已去围栏） */
  blockSource: string;
  lineStart: number;
  /** 该键是否仍有存活子视图/在飞任务；为真时不得被迁移抢占 */
  isBusy?: (ownerKey: string) => boolean;
}

/** 判定 mount 能否进入请求队列所需的事实 */
export interface MountScheduleFacts {
  snapshot: BlockSnapshot | null;
  /** 当前围栏内源码 */
  source: string;
  /** 同步 peek 是否命中；命中时调用方已采纳，不再请求 */
  peekHit: boolean;
  /** 该 ownerKey 是否已有在飞请求 */
  inFlight?: boolean;
}

/**
 * mount 路径唯一的请求谓词。
 * 空块、已有当前图、peek 命中、在飞请求、同源码错误态都不允许再发请求。
 */
export function canScheduleMount(facts: MountScheduleFacts): boolean {
  if (!facts.source.trim()) return false;
  if (facts.peekHit) return false;
  if (facts.inFlight) return false;
  if (hasSvgForSource(facts.snapshot, facts.source)) return false;
  const snapshot = facts.snapshot;
  if (snapshot && snapshot.phase === 'error' && sameSource(snapshot.source, facts.source)) {
    // 错误态同源码：重挂载保持错误卡，只有源码变化或显式重试才允许重新请求
    return false;
  }
  return true;
}

/**
 * 认领顺序：
 * 1. 精确键已有当前源码的 SVG → 直接采用；
 * 2. 同一文件内其他键有当前源码的 SVG：无子视图/在飞任务时迁移，旧键忙时克隆给新键（保留旧键）；
 * 3. 无可用候选 → 复用精确键的旧快照（保留旧图，交由触发门禁决定是否重渲）；
 * 4. 仍不存在 → 新建空闲快照（首渲由 mount 触发）。
 */
export function resolveMount(
  registry: BlockRegistry,
  input: ResolveMountInput,
): MountResolution {
  const { ownerKey, sourcePath, blockSource, lineStart, isBusy } = input;
  const exact = registry.get(ownerKey);

  if (exact && hasSvgForSource(exact, blockSource)) {
    // 已对应当前源码：只校正归属/行号，保留原 phase 与错误态，避免误标 stale
    if (exact.source === blockSource
      && exact.sourcePath === sourcePath
      && exact.lineStart === lineStart) {
      return { ownerKey, snapshot: exact, adopted: true, action: 'exact', created: false };
    }
    const aligned: BlockSnapshot = exact.source === blockSource
      ? { ...exact, sourcePath, lineStart }
      : {
        ...exact,
        sourcePath,
        source: blockSource,
        lineStart,
        lineCount: countLines(blockSource),
        phase: 'idle',
        error: null,
      };
    registry.set(aligned);
    return { ownerKey, snapshot: aligned, adopted: true, action: 'exact', created: false };
  }

  // 多候选按已应用序号优先，其次按行距最近；插入序不足以作为规则
  const candidates = registry.list()
    .filter((candidate) => candidate.ownerKey !== ownerKey)
    .filter((candidate) => candidate.sourcePath === sourcePath)
    .filter((candidate) => hasSvgForSource(candidate, blockSource))
    .sort((left, right) => (right.appliedSeq - left.appliedSeq)
      || (Math.abs(left.lineStart - lineStart) - Math.abs(right.lineStart - lineStart)));

  for (const candidate of candidates) {
    if (isBusy?.(candidate.ownerKey)) {
      // 旧 child 仍持有该键：克隆给新键，保留旧键与 phase，避免一次重排触发新请求
      const cloned: BlockSnapshot = {
        ...candidate,
        ownerKey,
        sourcePath,
        source: blockSource,
        lineStart,
        lineCount: countLines(blockSource),
      };
      registry.set(cloned);
      return {
        ownerKey,
        snapshot: cloned,
        adopted: true,
        action: 'clone',
        clonedFrom: candidate.ownerKey,
        created: false,
      };
    }

    registry.delete(candidate.ownerKey);
    const migrated: BlockSnapshot = {
      ...candidate,
      ownerKey,
      sourcePath,
      source: blockSource,
      lineStart,
      lineCount: countLines(blockSource),
      phase: 'idle',
      error: null,
    };
    registry.set(migrated);
    return {
      ownerKey,
      snapshot: migrated,
      adopted: true,
      action: 'migrate',
      migratedFrom: candidate.ownerKey,
      created: false,
    };
  }

  const snapshot = registry.ensure(ownerKey, sourcePath, blockSource, lineStart);
  return { ownerKey, snapshot, adopted: false, action: 'new', created: exact === undefined };
}

/**
 * 采纳同步取到的 SVG（peek 命中）：写入快照并标记 svgSource。
 * 未命中时原样返回，不产生任何状态变化。
 */
export function adoptSvg(
  registry: BlockRegistry,
  resolution: MountResolution,
  svg: string | null,
  source: string,
): BlockSnapshot {
  const base = registry.get(resolution.ownerKey) ?? resolution.snapshot;
  if (!svg) return base;

  const next: BlockSnapshot = {
    ...base,
    svg,
    svgSource: source,
    phase: 'idle',
    error: null,
  };
  registry.set(next);
  return next;
}
