/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供渲染结果的内存 LRU 缓存与可复现的缓存 key 计算。
 */

import { createHash } from 'node:crypto';
import type { DiagramFormat } from '../types';

/** 缓存 schema 版本；渲染参数或输出策略变化时递增，整体失效 */
export const CACHE_SCHEMA_VERSION = 1;

/** 默认条目上限 */
export const DEFAULT_CACHE_LIMIT = 50;

/** 默认总字节上限（48MB），与条目上限以先到者为准 */
export const DEFAULT_CACHE_BYTES = 48 * 1024 * 1024;

/** 缓存 key 的输入 */
export interface CacheKeyInput {
  /** 已归一化的源码（调用方必须传 normalizeDiagramSource 的结果） */
  source: string;
  format: DiagramFormat;
  /** jar 文件字节数，来自 FileProbe */
  jarSize: number;
  /** jar 文件 mtime（毫秒），内部取整到毫秒 */
  jarMtimeMs: number;
}

/**
 * 缓存 key = sha256(schemaVersion \0 format \0 jar 指纹 \0 源码)。
 * jar 被替换（size/mtime 变化）或源码变化都会得到不同 key。
 */
export function cacheKey(input: CacheKeyInput): string {
  const jarFingerprint = `${input.jarSize}:${Math.floor(input.jarMtimeMs)}`;
  const material = [
    String(CACHE_SCHEMA_VERSION),
    input.format,
    jarFingerprint,
    input.source,
  ].join('\u0000');
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

/** 一条缓存记录；只存 SVG 文本，不存源码 */
export interface CacheEntry {
  svg: string;
  /** UTF-8 字节数，用于总量淘汰 */
  bytes: number;
  /** 产出该结果的请求序号（诊断用） */
  seq: number;
  createdAt: number;
}

/** 缓存命中率统计；对外只暴露计数，不暴露 key 或源码 */
export interface CacheStats {
  entries: number;
  /** entries 的别名，兼容「hit/miss/size」的诊断叫法 */
  size: number;
  bytes: number;
  hits: number;
  misses: number;
}

/** 缓存读写契约 */
export interface RenderCache {
  get(key: string): CacheEntry | undefined;
  set(key: string, value: { svg: string; seq: number; createdAt?: number }): void;
  clear(): void;
  stats(): CacheStats;
}

/** 缓存容量配置 */
export interface CacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

/**
 * 创建 LRU 缓存。Map 的插入顺序即 LRU 顺序：
 * get 命中后重插到末尾，淘汰时删最早的 key。
 */
export function createRenderCache(options: CacheOptions = {}): RenderCache {
  const maxEntries = options.maxEntries ?? DEFAULT_CACHE_LIMIT;
  const maxBytes = options.maxBytes ?? DEFAULT_CACHE_BYTES;
  const entries = new Map<string, CacheEntry>();
  let totalBytes = 0;
  let hits = 0;
  let misses = 0;

  const evict = (): void => {
    while (entries.size > maxEntries || totalBytes > maxBytes) {
      const oldestKey = entries.keys().next();
      if (oldestKey.done) break;
      const oldest = entries.get(oldestKey.value);
      entries.delete(oldestKey.value);
      if (oldest) totalBytes -= oldest.bytes;
    }
  };

  return {
    get(key: string): CacheEntry | undefined {
      const entry = entries.get(key);
      if (!entry) {
        misses += 1;
        return undefined;
      }
      hits += 1;
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },

    set(key: string, value: { svg: string; seq: number; createdAt?: number }): void {
      const previous = entries.get(key);
      if (previous) {
        totalBytes -= previous.bytes;
        entries.delete(key);
      }
      const entry: CacheEntry = {
        svg: value.svg,
        bytes: Buffer.byteLength(value.svg, 'utf8'),
        seq: value.seq,
        createdAt: value.createdAt ?? Date.now(),
      };
      entries.set(key, entry);
      totalBytes += entry.bytes;
      evict();
    },

    clear(): void {
      entries.clear();
      totalBytes = 0;
      hits = 0;
      misses = 0;
    },

    stats(): CacheStats {
      return {
        entries: entries.size,
        size: entries.size,
        bytes: totalBytes,
        hits,
        misses,
      };
    },
  };
}
