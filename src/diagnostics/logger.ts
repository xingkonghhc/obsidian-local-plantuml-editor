/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供诊断日志 JSONL 单例：同步缓冲追加、大小轮转、字段截断与静默 IO 失败。
 */

import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

// 日志只记录运行诊断字段，不记录源码全文、文件路径或候选文本。

/** 配置项；每次配置都会重置为调用方给出的值 */
export interface LoggerOptions {
  /** 日志目录；空字符串表示不落盘 */
  dir?: string;
  /** 总开关；false 时不再接收任何事件 */
  enabled?: boolean;
  /** 详细日志开关；false 时 debug 事件被丢弃 */
  verbose?: boolean;
  /** 单文件轮转阈值 */
  maxBytes?: number;
  /** 保留的文件总数（含当前文件） */
  maxFiles?: number;
}

/** 默认单文件阈值：2MB */
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
/** 默认保留 3 份文件 */
export const DEFAULT_MAX_FILES = 3;

/** 单个字符串字段的最大长度；超出部分截断 */
const MAX_STRING_LENGTH = 200;
/** 数组字段的最大长度；超出部分丢弃 */
const MAX_ARRAY_LENGTH = 32;
/** 单行最大长度，防止异常字段撑爆日志 */
const MAX_LINE_LENGTH = 4096;
/** 缓冲到这个行数时自动落盘 */
const FLUSH_THRESHOLD = 32;

const LOG_FILE_NAME = 'ime.log';

let options: Required<LoggerOptions> = {
  dir: '',
  enabled: true,
  verbose: false,
  maxBytes: DEFAULT_MAX_BYTES,
  maxFiles: DEFAULT_MAX_FILES,
};
let buffer: string[] = [];
let currentBytes = 0;
let seq = 0;
let traceSeq = 0;
let session = createSessionId();
let lastCompletion: string[] = [];

/** 生成 8 位十六进制会话标识；不包含机器或用户信息 */
function createSessionId(): string {
  return Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
}

/** 当前日志文件绝对路径；未配置目录时返回空字符串 */
export function getLogFilePath(): string {
  return options.dir ? path.join(options.dir, LOG_FILE_NAME) : '';
}

/** 某一份轮转文件的路径；index=0 表示当前文件 */
function filePathAt(index: number): string {
  return path.join(options.dir, index === 0 ? LOG_FILE_NAME : `ime.${index}.log`);
}

/** 确保日志目录存在；失败时静默，后续写入自行失败 */
function ensureDir(): void {
  if (!options.dir) return;
  try {
    mkdirSync(options.dir, { recursive: true });
  } catch {
    // 目录不可用属于外部环境问题，日志不得影响插件运行
  }
}

/** 读取当前文件大小；不存在或失败时返回 0 */
function readCurrentBytes(): number {
  if (!options.dir) return 0;
  try {
    return statSync(getLogFilePath()).size;
  } catch {
    return 0;
  }
}

/** 配置单例；未提供的字段回落到默认值，便于测试重置 */
export function configure(next: LoggerOptions = {}): void {
  options = {
    dir: next.dir ?? '',
    enabled: next.enabled ?? true,
    verbose: next.verbose ?? false,
    maxBytes: typeof next.maxBytes === 'number' && next.maxBytes > 0
      ? next.maxBytes
      : DEFAULT_MAX_BYTES,
    maxFiles: typeof next.maxFiles === 'number' && next.maxFiles > 0
      ? Math.max(1, Math.floor(next.maxFiles))
      : DEFAULT_MAX_FILES,
  };
  buffer = [];
  ensureDir();
  currentBytes = readCurrentBytes();
}

/** 递归截断字符串与数组，保持日志行长度可控 */
function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[depth]';
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH)}…`
      : value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_LENGTH).map((item) => sanitize(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const sanitized = sanitize(item, depth + 1);
      if (sanitized !== undefined) output[key] = sanitized;
    }
    return output;
  }
  return value;
}

/** 生成一行 JSON；序列化失败时返回 null */
function formatLine(level: string, event: string, fields: Record<string, unknown>): string | null {
  try {
    const line = JSON.stringify({
      v: 1,
      ts: Date.now(),
      seq: (seq += 1),
      session,
      level,
      event,
      fields: sanitize(fields) ?? {},
    });
    return line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line;
  } catch {
    return null;
  }
}

/** 把当前文件改名为 ime.1.log，旧文件顺次后移；最多保留 maxFiles 份 */
function rotate(): void {
  if (!options.dir) return;
  const maxIndex = options.maxFiles - 1;
  try {
    if (maxIndex <= 0) {
      rmSync(getLogFilePath(), { force: true });
      return;
    }
    rmSync(filePathAt(maxIndex), { force: true });
    for (let index = maxIndex - 1; index >= 1; index -= 1) {
      const source = filePathAt(index);
      if (existsSync(source)) renameSync(source, filePathAt(index + 1));
    }
    if (existsSync(getLogFilePath())) renameSync(getLogFilePath(), filePathAt(1));
  } catch {
    // 轮转失败不抛出；继续写当前文件，最多失去大小限制
  }
  currentBytes = 0;
}

/** 立即把缓冲写入文件；IO 失败静默丢弃 */
export function flush(): void {
  if (buffer.length === 0 || !options.enabled || !options.dir) {
    buffer = [];
    return;
  }
  ensureDir();
  const text = `${buffer.join('\n')}\n`;
  const bytes = Buffer.byteLength(text, 'utf8');
  // 批次边界轮转：当前文件已有内容且本批会越过阈值时，先滚动再写新文件。
  if (currentBytes > 0 && currentBytes + bytes > options.maxBytes) rotate();

  buffer = [];
  try {
    appendFileSync(getLogFilePath(), text, { encoding: 'utf8' });
    currentBytes += bytes;
  } catch {
    // 磁盘满、权限不足或路径被占用：日志不得影响插件功能
  }
}

/** 追加一条事件；enabled=false 时直接丢弃 */
export function log(event: string, fields: Record<string, unknown> = {}, level = 'info'): void {
  if (!options.enabled || !event) return;
  const line = formatLine(level, event, fields);
  if (!line) return;
  buffer.push(line);
  if (level === 'warn' || level === 'error' || buffer.length >= FLUSH_THRESHOLD) flush();
}

/** 追加一条调试事件；只有 verbose=true 时才记录 */
export function debug(event: string, fields: Record<string, unknown> = {}): void {
  if (!options.verbose) return;
  log(event, fields, 'debug');
}

/** 生成一个会话内唯一的追踪标识 */
export function nextTrace(): string {
  traceSeq += 1;
  return `${session}-${traceSeq}`;
}

/** 记录最近一次补全结果标签，供弹窗诊断对比当前候选 */
export function setLastCompletion(labels: readonly string[]): void {
  lastCompletion = labels.slice(0, MAX_ARRAY_LENGTH);
}

/** 读取最近一次补全结果标签 */
export function getLastCompletion(): readonly string[] {
  return lastCompletion;
}

/** 清空缓冲与全部日志文件；路径本身保留 */
export function clear(): void {
  buffer = [];
  if (!options.dir) return;
  try {
    for (let index = 0; index < options.maxFiles; index += 1) {
      rmSync(filePathAt(index), { force: true });
    }
  } catch {
    // 文件被占用时只尽力清理，不向调用方抛错
  }
  currentBytes = 0;
}
