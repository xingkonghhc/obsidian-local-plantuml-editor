/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供可注入的时钟与文件探测抽象，并实现 jar 指纹与 java 可执行性探测。
 */

import { stat } from 'node:fs/promises';
import type { ProcessRunner } from '../types';
import { redact } from './errors';

/** java -version 探测的默认超时（毫秒） */
export const JAVA_PROBE_TIMEOUT_MS = 2000;

/**
 * 定时器抽象：单测用 ManualClock 显式推进 5s 超时，
 * 不依赖 vi.useFakeTimers，避免与真实 Promise 微任务互相干扰。
 */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

/** 生产时钟；Node 的 setTimeout 返回对象，这里统一收敛为数字句柄 */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number): number =>
    globalThis.setTimeout(fn, ms) as unknown as number,
  clearTimeout: (handle: number): void =>
    globalThis.clearTimeout(handle as unknown as NodeJS.Timeout),
};

/** 文件探测结果；exists=false 时其余字段为 0 */
export interface FileStat {
  exists: boolean;
  isFile: boolean;
  size: number;
  mtimeMs: number;
}

/** 文件探测抽象；测试用 FakeFileProbe 注入可编程结果 */
export interface FileProbe {
  stat(path: string): Promise<FileStat>;
}

/** 基于 node:fs 的生产实现；任何 stat 失败都按「不存在」处理，不向上抛 */
export class NodeFileProbe implements FileProbe {
  async stat(path: string): Promise<FileStat> {
    try {
      const info = await stat(path);
      return {
        exists: true,
        isFile: info.isFile(),
        size: info.size,
        mtimeMs: info.mtimeMs,
      };
    } catch {
      return { exists: false, isFile: false, size: 0, mtimeMs: 0 };
    }
  }
}

/** jar 不可用的原因，供设置页展示 */
export type JarProblem = 'not-configured' | 'missing' | 'not-file' | 'empty';

/** jar 探测结果；ok=true 才允许 spawn */
export interface JarProbeResult {
  configured: boolean;
  path: string;
  exists: boolean;
  size: number;
  mtimeMs: number;
  ok: boolean;
  problem?: JarProblem;
}

/** 校验 jar：路径非空、存在、是文件、字节数 > 0；同时产出缓存指纹字段 */
export async function probeJar(probe: FileProbe, jarPath: string): Promise<JarProbeResult> {
  const base: JarProbeResult = {
    configured: Boolean(jarPath && jarPath.trim()),
    path: jarPath,
    exists: false,
    size: 0,
    mtimeMs: 0,
    ok: false,
  };
  if (!base.configured) {
    return { ...base, problem: 'not-configured' };
  }
  const info = await probe.stat(jarPath);
  if (!info.exists) {
    return { ...base, problem: 'missing' };
  }
  if (!info.isFile) {
    return { ...base, exists: true, size: info.size, mtimeMs: info.mtimeMs, problem: 'not-file' };
  }
  if (info.size <= 0) {
    return { ...base, exists: true, size: info.size, mtimeMs: info.mtimeMs, problem: 'empty' };
  }
  return {
    configured: true,
    path: jarPath,
    exists: true,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ok: true,
  };
}

/** java 探测结果 */
export interface JavaProbeResult {
  found: boolean;
  version?: string;
  error?: string;
}

/** 从 `java -version` 输出解析版本号（stdout/stderr 均可） */
export function parseJavaVersion(text: string): string | undefined {
  const quoted = /version\s+"([^"]+)"/i.exec(text);
  if (quoted) return quoted[1];
  const plain = /\b(?:openjdk|java)\s+(\d+(?:\.\d+)*)/i.exec(text);
  return plain ? plain[1] : undefined;
}

/**
 * 通过注入的 ProcessRunner 执行 `java -version`（不启动 jar），2s 超时。
 * 永不 reject：失败以 { found:false, error } 返回，供 EnvReport 展示。
 */
export function probeJava(
  runner: ProcessRunner,
  clock: Clock,
  command: string,
  timeoutMs: number = JAVA_PROBE_TIMEOUT_MS,
): Promise<JavaProbeResult> {
  return new Promise<JavaProbeResult>((resolve) => {
    let handle: ReturnType<ProcessRunner['spawn']> | null = null;
    let timer = 0;
    let settled = false;
    const chunks: string[] = [];

    const finish = (result: JavaProbeResult): void => {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timer);
      try {
        handle?.end();
      } catch {
        // 关闭失败不影响诊断结果
      }
      resolve(result);
    };

    const onSpawnFailure = (err: Error): void => {
      finish({ found: false, error: redact(err.message) });
    };

    timer = clock.setTimeout(() => {
      try {
        handle?.kill();
      } catch {
        // 忽略 kill 失败
      }
      finish({ found: false, error: `执行 ${command} -version 超时（${timeoutMs}ms）` });
    }, timeoutMs);

    try {
      handle = runner.spawn({ command, args: ['-version'] });
    } catch (err) {
      finish({ found: false, error: redact(err instanceof Error ? err.message : String(err)) });
      return;
    }

    handle.onStdout((chunk) => chunks.push(chunk.toString('utf8')));
    handle.onStderr((chunk) => chunks.push(chunk.toString('utf8')));
    handle.onError(onSpawnFailure);
    handle.onExit((info) => {
      const text = chunks.join('\n').trim();
      const version = parseJavaVersion(text);
      if (info.code === 0 && version) {
        finish({ found: true, version });
        return;
      }
      const exit = info.code ?? info.signal ?? '未知';
      finish({
        found: false,
        ...(version ? { version } : {}),
        error: redact(text || `java -version 退出（${exit}）`),
      });
    });
  });
}
