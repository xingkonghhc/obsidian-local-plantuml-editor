/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 定义代码块渲染状态机、按 ownerKey 的状态注册表与围栏块/光标定位纯函数。
 */

import type { FloatingBlockRef, RenderError, RenderSuccess } from '../types';

/** 300 行以上视为大图：渲染中/未更新时给出更明确的提示 */
export const LARGE_SOURCE_LINES = 300;

/**
 * 代码块渲染阶段。
 * idle=无在飞请求（有图即“已就绪”）；rendering=首帧渲染中；stale=保留旧图等待新结果；error=失败。
 */
export type BlockPhase = 'idle' | 'rendering' | 'stale' | 'error';

/** 每个代码块的持久快照；Live Preview 重建后据此恢复上一版 SVG */
export interface BlockSnapshot {
  ownerKey: string;
  sourcePath: string;
  /** 围栏内源码（已去除围栏本身） */
  source: string;
  /** 与 svg 严格对应的源码；svg 为 null 时必须为 null（新增契约） */
  svgSource: string | null;
  /** 起始行（0 基），用于标题与光标定位 */
  lineStart: number;
  lineCount: number;
  phase: BlockPhase;
  /** 最近一次发出的请求序号 */
  latestSeq: number;
  /** 最近一次成功上屏的请求序号 */
  appliedSeq: number;
  /** 当前可展示的 SVG；渲染中永远保留上一版 */
  svg: string | null;
  error: RenderError | null;
}

/** 扫描得到的 plantuml/puml 围栏块；行号均为 0 基 */
export interface FencedBlock {
  startLine: number;
  endLine: number;
  lang: string;
  source: string;
  /** 是否存在真正的闭合围栏行；false 表示延伸到文末 */
  closed: boolean;
}

/** 统计有效行数：归一化换行，忽略末尾空行 */
export function countLines(source: string): number {
  const normalized = source.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return normalized ? normalized.split('\n').length : 0;
}

/** 是否达到大图阈值（300+ 行） */
export function isLargeSource(source: string): boolean {
  return countLines(source) >= LARGE_SOURCE_LINES;
}

/** 新建空闲快照；注册表与 child 首次加载共用 */
export function createBlockSnapshot(
  ownerKey: string,
  sourcePath: string,
  source: string,
  lineStart = 0,
): BlockSnapshot {
  return {
    ownerKey,
    sourcePath,
    source,
    svgSource: null,
    lineStart,
    lineCount: countLines(source),
    phase: 'idle',
    latestSeq: 0,
    appliedSeq: 0,
    svg: null,
    error: null,
  };
}

/**
 * 开始一次渲染：有旧图进入 stale（保留旧图），无旧图进入 rendering。
 * 新请求同时清空上一次错误，避免错误条与进度条并存。
 */
export function beginRender(previous: BlockSnapshot, source: string, seq: number): BlockSnapshot {
  return {
    ...previous,
    source,
    lineCount: countLines(source),
    phase: previous.svg ? 'stale' : 'rendering',
    latestSeq: seq,
    error: null,
  };
}

/**
 * 应用成功结果：同时记下这份 svg 对应的源码，供「当前源码是否已有图」判定。
 * 严格序号门：只有 seq 等于当前 latestSeq 且大于已应用序号才上屏；
 * 重复或过期的结果原样返回，调用方可用引用相等判断是否跳过 DOM 更新。
 */
export function applyRenderSuccess(
  previous: BlockSnapshot,
  result: RenderSuccess,
  source: string,
): BlockSnapshot {
  if (result.seq !== previous.latestSeq || result.seq <= previous.appliedSeq) return previous;
  return {
    ...previous,
    svg: result.svg,
    svgSource: source,
    appliedSeq: result.seq,
    phase: 'idle',
    error: null,
  };
}

/** 归一化源码比较：忽略换行风格与末尾空行，避免 CRLF/尾换行被当成源码变化 */
export function sameSource(left: string | null | undefined, right: string | null | undefined): boolean {
  return normalizeSource(left ?? '') === normalizeSource(right ?? '');
}

function normalizeSource(source: string): string {
  return source.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
}

/** 快照里是否已有「对应当前源码」的 SVG；adopt/首渲/保存门禁共用 */
export function hasSvgForSource(
  snapshot: BlockSnapshot | null | undefined,
  source: string,
): boolean {
  return Boolean(
    snapshot
    && snapshot.svg !== null
    && snapshot.svgSource !== null
    && sameSource(snapshot.svgSource, source),
  );
}

/** 应用失败结果；保留上一版 SVG，仅切换为错误态 */
export function applyRenderFailure(
  previous: BlockSnapshot,
  error: RenderError,
  seq: number,
): BlockSnapshot {
  if (seq !== previous.latestSeq) return previous;
  return { ...previous, phase: 'error', error };
}

/** 取消结果永远不产生可见变化 */
export function applyRenderCancelled(previous: BlockSnapshot): BlockSnapshot {
  return previous;
}

/** 空代码块快照：清空旧图与错误，保留归属信息；seq 用于作废在飞结果 */
export function createEmptySnapshot(
  base: BlockSnapshot,
  source: string,
  seq: number,
): BlockSnapshot {
  return {
    ...base,
    source,
    svg: null,
    svgSource: null,
    lineCount: 0,
    phase: 'idle',
    latestSeq: seq,
    error: null,
  };
}

/** 把内部快照映射为浮窗契约的展示状态 */
export function toFloatingRef(snapshot: BlockSnapshot, title: string): FloatingBlockRef {
  const state: FloatingBlockRef['state'] = (() => {
    if (snapshot.phase === 'error') return 'error';
    if (snapshot.phase === 'stale') return 'stale';
    if (snapshot.phase === 'rendering') return snapshot.svg ? 'stale' : 'rendering';
    return snapshot.svg ? 'ready' : 'empty';
  })();

  return {
    ownerKey: snapshot.ownerKey,
    sourcePath: snapshot.sourcePath,
    svg: snapshot.svg,
    source: snapshot.source,
    title,
    state,
    ...(snapshot.phase === 'error' && snapshot.error ? { error: snapshot.error } : {}),
  };
}

/**
 * 按 ownerKey 保存状态。
 * child 卸载不删除快照：Live Preview 重建后可立刻恢复上一版图，避免闪白。
 */
export class BlockRegistry {
  private readonly blocks = new Map<string, BlockSnapshot>();

  /**
   * 取快照；不存在时新建。
   * 源码变化时只推进 source 并保留旧 svg/svgSource（有图则 stale），
   * 让「这张图对应哪份源码」始终可判定；真正的请求发号由 beginRender 负责。
   */
  ensure(ownerKey: string, sourcePath: string, source: string, lineStart = 0): BlockSnapshot {
    const existing = this.blocks.get(ownerKey);
    if (!existing) {
      const created = createBlockSnapshot(ownerKey, sourcePath, source, lineStart);
      this.blocks.set(ownerKey, created);
      return created;
    }
    if (existing.source === source) {
      if (existing.sourcePath === sourcePath && existing.lineStart === lineStart) return existing;
      const aligned: BlockSnapshot = { ...existing, sourcePath, lineStart };
      this.blocks.set(ownerKey, aligned);
      return aligned;
    }

    const next: BlockSnapshot = {
      ...existing,
      sourcePath,
      source,
      lineStart,
      lineCount: countLines(source),
      phase: existing.svg ? 'stale' : existing.phase === 'rendering' ? 'rendering' : 'idle',
      error: null,
    };
    this.blocks.set(ownerKey, next);
    return next;
  }

  get(ownerKey: string): BlockSnapshot | undefined {
    return this.blocks.get(ownerKey);
  }

  set(snapshot: BlockSnapshot): void {
    this.blocks.set(snapshot.ownerKey, snapshot);
  }

  /** 以旧快照为基准更新；不存在时返回 undefined，由调用方先 ensure */
  update(
    ownerKey: string,
    updater: (previous: BlockSnapshot) => BlockSnapshot,
  ): BlockSnapshot | undefined {
    const previous = this.blocks.get(ownerKey);
    if (!previous) return undefined;
    const next = updater(previous);
    this.blocks.set(ownerKey, next);
    return next;
  }

  delete(ownerKey: string): void {
    this.blocks.delete(ownerKey);
  }

  list(): BlockSnapshot[] {
    return Array.from(this.blocks.values());
  }

  clear(): void {
    this.blocks.clear();
  }
}

// ---------------------------------------------------------------------------
// 围栏块扫描与光标定位（纯函数，必须可单测）
// ---------------------------------------------------------------------------

interface FenceLine {
  char: '`' | '~';
  length: number;
  info: string;
}

/** 匹配围栏行：最多 3 个前导空格 + 3 个以上反引号/波浪号 + 可选 info */
function matchFence(line: string): FenceLine | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1];
  return {
    char: marker[0] as '`' | '~',
    length: marker.length,
    info: match[2] ?? '',
  };
}

function isPlantumlLang(lang: string): boolean {
  const normalized = lang.trim().toLowerCase();
  return normalized === 'plantuml' || normalized === 'puml';
}

/**
 * 扫描整篇文本中的 plantuml/puml 围栏块。
 * 支持三反引号与 ~~~、最多 3 空格缩进；未闭合围栏按“延伸到文末”处理。
 */
export function findPlantumlBlocks(text: string): FencedBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: FencedBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const open = matchFence(lines[index]);
    if (!open || open.info.trim() === '') {
      index += 1;
      continue;
    }

    const lang = (open.info.trim().split(/\s+/)[0] ?? '').toLowerCase();
    let close = index + 1;
    while (close < lines.length) {
      const candidate = matchFence(lines[close]);
      if (
        candidate
        && candidate.char === open.char
        && candidate.length >= open.length
        && candidate.info.trim() === ''
      ) {
        break;
      }
      close += 1;
    }

    if (isPlantumlLang(lang)) {
      blocks.push({
        startLine: index,
        endLine: close < lines.length ? close : Math.max(index, lines.length - 1),
        lang,
        source: lines.slice(index + 1, close).join('\n'),
        closed: close < lines.length,
      });
    }
    index = close + 1;
  }

  return blocks;
}

/**
 * 光标行 → 命中块。
 * 围栏行（开/闭）与块内所有行都算命中，满足“光标停在代码块内部即触发浮窗”。
 */
export function findBlockAtLine(blocks: FencedBlock[], line: number): FencedBlock | null {
  for (const block of blocks) {
    if (line >= block.startLine && line <= block.endLine) return block;
  }
  return null;
}

/** 稳定块标识：文件路径 + 起始行；同一行冲突时用序号消歧 */
export function toOwnerKey(sourcePath: string, blockStartLine: number, indexInFile = 0): string {
  return indexInFile > 0
    ? `${sourcePath}:${blockStartLine}#${indexInFile}`
    : `${sourcePath}:${blockStartLine}`;
}
