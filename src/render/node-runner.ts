/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供进程抽象类型，并把 Node 子进程的流事件适配为可注入的进程句柄。
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

/** 子进程启动参数；args 必须为数组，禁止拼接 shell 字符串 */
export interface SpawnOptions {
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
}

/** 子进程退出信息；spawn 失败时 error 携带 ENOENT/EACCES */
export interface ProcessExitInfo {
  code: number | null;
  signal: string | null;
  error?: Error;
}

/** 子进程句柄；写失败通过 onError 通知，不抛出 */
export interface ProcessHandle {
  readonly pid?: number;
  write(chunk: string): void;
  end(): void;
  kill(): void;
  onStdout(cb: (chunk: Buffer) => void): void;
  onStderr(cb: (chunk: Buffer) => void): void;
  onError(cb: (err: Error) => void): void;
  onExit(cb: (info: ProcessExitInfo) => void): void;
}

/**
 * 把 Node 子进程适配为 ProcessHandle：
 * 收集回调、逐个容错触发，并把 stdin/stdout/stderr 的 error 统一走 onError。
 */
export function toProcessHandle(child: ChildProcessWithoutNullStreams): ProcessHandle {
  const stdoutHandlers: Array<(chunk: Buffer) => void> = [];
  const stderrHandlers: Array<(chunk: Buffer) => void> = [];
  const errorHandlers: Array<(err: Error) => void> = [];
  const exitHandlers: Array<(info: ProcessExitInfo) => void> = [];

  const emit = <T>(handlers: Array<(arg: T) => void>, arg: T): void => {
    for (const handler of [...handlers]) {
      try {
        handler(arg);
      } catch {
        // 单个监听器异常不得阻断其它监听器
      }
    }
  };

  child.stdout.on('data', (chunk: Buffer) => emit(stdoutHandlers, chunk));
  child.stderr.on('data', (chunk: Buffer) => emit(stderrHandlers, chunk));
  child.stdin.on('error', (err: Error) => emit(errorHandlers, err));
  child.stdout.on('error', (err: Error) => emit(errorHandlers, err));
  child.stderr.on('error', (err: Error) => emit(errorHandlers, err));
  child.on('error', (err: Error) => emit(errorHandlers, err));
  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) =>
    emit(exitHandlers, { code, signal }),
  );

  return {
    pid: child.pid,

    write(chunk: string): void {
      try {
        child.stdin.write(chunk);
      } catch (err) {
        emit(errorHandlers, err instanceof Error ? err : new Error(String(err)));
      }
    },

    end(): void {
      try {
        child.stdin.end();
      } catch (err) {
        emit(errorHandlers, err instanceof Error ? err : new Error(String(err)));
      }
    },

    kill(): void {
      try {
        child.kill();
      } catch {
        // 进程已退出时 kill 失败可忽略
      }
    },

    onStdout(cb) {
      stdoutHandlers.push(cb);
    },
    onStderr(cb) {
      stderrHandlers.push(cb);
    },
    onError(cb) {
      errorHandlers.push(cb);
    },
    onExit(cb) {
      exitHandlers.push(cb);
    },
  };
}
