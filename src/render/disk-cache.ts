/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供只存 SVG 文本的同步磁盘缓存，任何 IO 失败都静默降级。
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DiagramFormat } from '../types';
import { isSvgText, normalizeDiagramSource } from './pipe-protocol';

/** 磁盘缓存契约；所有方法同步且绝不抛异常 */
export interface DiskCache {
  /** 按源码+格式读取 SVG；未命中或环境不可用时返回 null */
  getSync(source: string, format: DiagramFormat): string | null;
  /** 写入 SVG；先写临时文件再 rename，避免读到半截内容 */
  setSync(source: string, format: DiagramFormat, svg: string): void;
  /** 删除整个缓存目录；失败静默 */
  clear(): void;
}

/** 创建磁盘缓存所需的目录；空字符串表示禁用磁盘层 */
export interface DiskCacheOptions {
  dir: string;
}

/** 临时文件序号：同一毫秒内多次写入也不会互相覆盖 */
let tmpSeq = 0;

/**
 * 缓存 key = sha256(format \0 归一化源码)。
 * 归一化必须与渲染请求同源（normalizeDiagramSource），否则 peek 与写入永远不同 key。
 * 只哈希源码，不落盘源码。
 */
export function diskCacheKey(format: DiagramFormat, source: string): string {
  const material = `${format}\u0000${normalizeDiagramSource(source)}`;
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

/**
 * 创建同步磁盘缓存。
 * 目录不可写、文件被占用、内容损坏等情况一律返回 null / 无操作，由内存层兜底。
 */
export function createDiskCache(options: DiskCacheOptions): DiskCache {
  const dir = options.dir.trim();

  return {
    getSync(source: string, format: DiagramFormat): string | null {
      if (!dir) return null;
      try {
        const text = readFileSync(join(dir, `${diskCacheKey(format, source)}.svg`), 'utf8');
        // 损坏或被外部改写的文件不得当作图采纳
        return text.trim() && isSvgText(text) ? text : null;
      } catch {
        return null;
      }
    },

    setSync(source: string, format: DiagramFormat, svg: string): void {
      if (!dir || !svg) return;
      const target = join(dir, `${diskCacheKey(format, source)}.svg`);
      let tmp = '';
      try {
        mkdirSync(dir, { recursive: true });
        tmpSeq += 1;
        tmp = `${target}.${process.pid}.${tmpSeq}.tmp`;
        writeFileSync(tmp, svg, 'utf8');
        renameSync(tmp, target);
      } catch {
        // 写入失败时不留下临时文件；rename 失败的目标文件由下次写入覆盖
        if (tmp) {
          try {
            unlinkSync(tmp);
          } catch {
            // 临时文件不存在或不可删：忽略
          }
        }
      }
    },

    clear(): void {
      if (!dir) return;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // 目录被占用时保留旧文件：后续写入仍会按源码 key 覆盖
      }
    },
  };
}
