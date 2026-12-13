/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 实现挂载期的快照认领、跨 ownerKey 迁移与同步采纳，不发起渲染请求。
 */

import {
  countLines,
  hasSvgForSource,
  type BlockRegistry,
  type BlockSnapshot,
} from './state';

/** 一次挂载认领的结果；snapshot 已对齐 sourcePath/lineStart */
export interface MountResolution {
  ownerKey: string;
  snapshot: BlockSnapshot;
  /** 是否已拿到「对应当前源码」的 SVG（可直接同帧呈现） */
  adopted: boolean;
  /** 由旧键迁移而来时的旧键 */
  migratedFrom?: string;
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

/**
 * 认领顺序：
 * 1. 精确键已有当前源码的 SVG → 直接采用；
 * 2. 同一文件内其他键有当前源码的 SVG 且无子视图/在飞任务 → 迁移键后采用；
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
      return { ownerKey, snapshot: exact, adopted: true, created: false };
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
    return { ownerKey, snapshot: aligned, adopted: true, created: false };
  }

  for (const candidate of registry.list()) {
    if (candidate.ownerKey === ownerKey) continue;
    if (candidate.sourcePath !== sourcePath) continue;
    if (!hasSvgForSource(candidate, blockSource)) continue;
    if (isBusy?.(candidate.ownerKey)) continue;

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
      migratedFrom: candidate.ownerKey,
      created: false,
    };
  }

  const snapshot = registry.ensure(ownerKey, sourcePath, blockSource, lineStart);
  return { ownerKey, snapshot, adopted: false, created: exact === undefined };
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
