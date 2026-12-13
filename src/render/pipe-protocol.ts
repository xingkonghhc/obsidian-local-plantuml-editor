/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现 PlantUML -pipe 协议的源码归一化、单图约束与 stdout 分帧纯逻辑。
 */

/** 单帧超时（毫秒）；从开始写入 stdin 计时，排队时间不计入 */
export const PIPE_TIMEOUT_MS = 5000;

/** 预热预算（毫秒）；冷启动 + 类加载，独立于单帧超时 */
export const WARMUP_TIMEOUT_MS = 10000;

/** 单帧字节上限；超过即判定失步并重启进程 */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** SVG 帧结束标记；PlantUML 的 SVG 输出只有这一处会出现 */
export const FRAME_TERMINATOR = '</svg>';

/** 预热图：内容固定且丢弃，用于验证协议并摊薄 JVM 冷启动 */
export const WARMUP_SOURCE = '@startuml\nA -> B: warmup\n@enduml';

const START_RE = /@startuml\b/i;
const END_RE = /@enduml\b/i;

/** 分帧时长度小于该值且不含 `<svg` 不判垃圾，避免误伤 `<?xml` 前缀 */
const GARBAGE_MIN_BYTES = 1024;

/**
 * 归一化源码：去 BOM、统一换行、去首尾空白。
 * 归一化结果同时用于哈希与写入，保证 CRLF/LF 共享同一缓存条目。
 */
export function normalizeSource(source: string): string {
  return source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
}

/**
 * 单图约束：取第一个完整 `@startuml ... @enduml` 块；
 * 没有 `@startuml` 时自动包裹。多图会导致一次 stdout 返回多帧，必须在此收敛。
 */
export function normalizeDiagramSource(source: string): string {
  const normalized = normalizeSource(source);
  if (!normalized) return '';
  const start = START_RE.exec(normalized);
  if (!start) return `@startuml\n${normalized}\n@enduml`;
  const fromStart = normalized.slice(start.index);
  const end = END_RE.exec(fromStart);
  if (!end) return fromStart;
  return fromStart.slice(0, end.index + end[0].length);
}

/** 写入 stdin 的帧文本：一次 write，末尾补换行让 PlantUML 认为块已结束 */
export function encodeFrame(source: string): string {
  return `${normalizeDiagramSource(source)}\n`;
}

/** 粗判一段文本是否是 SVG（只认开标签，不做 XML 解析） */
export function isSvgText(text: string): boolean {
  return text.toLowerCase().includes('<svg');
}

/** 一帧的结束位置；start 恒为 0，保留字段便于调用方定位 */
export interface FrameEnd {
  start: number;
  end: number;
}

/**
 * 在 Buffer 中查找 `</svg>`（大小写不敏感，按 latin1 搜索保证字节偏移不变）。
 * 找到返回结束位置，否则 null。纯函数，供单测直接覆盖。
 */
export function findFrameEnd(buffer: Buffer, from = 0): FrameEnd | null {
  if (from >= buffer.length) return null;
  const haystack = buffer.toString('latin1', from).toLowerCase();
  const index = haystack.indexOf(FRAME_TERMINATOR);
  if (index < 0) return null;
  const start = from + index;
  return { start, end: start + FRAME_TERMINATOR.length };
}

/** 未成帧缓冲的异常类型 */
export type FrameProblem = 'too-large' | 'garbage';

/**
 * 判定未成帧缓冲是否已经不可恢复：
 * 超过字节上限，或积累了 1KB 以上仍看不到 `<svg`。
 */
export function frameProblem(buffer: Buffer, maxBytes = MAX_FRAME_BYTES): FrameProblem | null {
  if (buffer.length > maxBytes) return 'too-large';
  if (buffer.length > GARBAGE_MIN_BYTES && !isSvgText(buffer.toString('latin1'))) {
    return 'garbage';
  }
  return null;
}

/** 一次 push 的分帧结果 */
export interface FrameReadResult {
  /** 本次新完成的完整 SVG 帧（通常为 0 或 1 个） */
  frames: string[];
  /** 是否已失步；为 true 时调用方必须 kill 进程并重建 */
  desync: boolean;
}

/**
 * 有状态的增量分帧器：只在新增字节与上一帧的末尾扫描，避免整块重复转码。
 * 不做 IO、不依赖定时器，可直接单测。
 */
export class SvgFrameReader {
  private buffer: Buffer = Buffer.alloc(0);
  /** 已扫描到的偏移；-1 表示缓冲区被替换，下次从头扫描 */
  private scannedUpTo = 0;

  constructor(private readonly maxBytes: number = MAX_FRAME_BYTES) {}

  /** 已缓存但尚未成帧的字节数（诊断用） */
  get pendingBytes(): number {
    return this.buffer.length;
  }

  /** 丢弃所有未成帧字节；超时/崩溃后重建进程时调用 */
  reset(): void {
    this.buffer = Buffer.alloc(0);
    this.scannedUpTo = 0;
  }

  push(chunk: Buffer): FrameReadResult {
    const previousLength = this.buffer.length;
    this.buffer =
      previousLength === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    // 术语可能跨 chunk 边界，回退到上次扫描位置前 5 字节重新扫描
    const searchFrom = Math.max(0, this.scannedUpTo - (FRAME_TERMINATOR.length - 1));
    const found = findFrameEnd(this.buffer, searchFrom);
    if (!found) {
      this.scannedUpTo = this.buffer.length;
      const problem = frameProblem(this.buffer, this.maxBytes);
      if (problem) {
        this.buffer = Buffer.alloc(0);
        this.scannedUpTo = 0;
        return { frames: [], desync: true };
      }
      return { frames: [], desync: false };
    }

    const frame = this.buffer.subarray(0, found.end).toString('utf8').trim();
    // 余下字节保留在缓冲区，下次 push 从头扫描（单图约束保证正常情况不会出现）
    this.buffer = this.buffer.subarray(found.end);
    this.scannedUpTo = 0;
    if (!isSvgText(frame)) {
      // 截断出来却不是 SVG：宁可报失步，也不把错误内容当正确图
      this.buffer = Buffer.alloc(0);
      return { frames: [], desync: true };
    }
    return { frames: [frame], desync: false };
  }
}
