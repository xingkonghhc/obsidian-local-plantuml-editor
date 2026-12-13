/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现常驻 PlantUML JVM 会话：参数构造、单帧超时、崩溃重启与终止。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ProcessRunner, RenderError, RenderErrorKind } from '../types';
import {
  classifySpawnError,
  createError,
  createSyntaxError,
  resolveSyntaxHint,
  sourceLineAt,
} from './errors';
import {
  toProcessHandle,
  type ProcessExitInfo,
  type ProcessHandle,
  type SpawnOptions,
} from './node-runner';
import {
  isSvgText,
  normalizeDiagramSource,
  PIPE_TIMEOUT_MS,
  SvgFrameReader,
  WARMUP_SOURCE,
  WARMUP_TIMEOUT_MS,
} from './pipe-protocol';
import type { Clock } from './probe';

// 类型与生产实现仍从 process.ts 导出，保持既有的导入路径稳定
export type { ProcessRunner } from '../types';
export type { ProcessExitInfo, ProcessHandle, SpawnOptions } from './node-runner';

/** PlantUML 默认图幅上限（像素）；300 行以上的大图需要放宽 */
export const PLANTUML_LIMIT_SIZE = 16384;

/** stderr 环形缓冲长度：只用于分类与诊断，不参与分帧 */
const STDERR_TAIL_BYTES = 4096;

/** PlantUML 先写 stdout 错误图、后写 stderr 定位；出帧后留一小段收敛窗口 */
const STDERR_SETTLE_STEP_MS = 8;
const STDERR_SETTLE_MAX_MS = 48;

/**
 * 构造 java 参数数组。`-D*` 必须在 `-jar` 之前；路径原样作为单个参数传入，含空格/中文也安全。
 */
export function buildJavaArgs(
  jarPath: string,
  limitSize: number = PLANTUML_LIMIT_SIZE,
): string[] {
  return [
    '-Djava.awt.headless=true',
    '-Dfile.encoding=UTF-8',
    `-DPLANTUML_LIMIT_SIZE=${limitSize}`,
    '-jar',
    jarPath,
    '-pipe',
    '-tsvg',
    '-charset',
    'UTF-8',
  ];
}

/**
 * 生产实现：shell:false + 三根管道；事件接线集中在 node-runner.ts。
 * 这是 render/** 内唯一真正启动子进程的地方。
 */
export class NodeProcessRunner implements ProcessRunner {
  spawn(options: SpawnOptions): ProcessHandle {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv | undefined,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;
    return toProcessHandle(child);
  }
}

/** 会话状态（诊断用） */
export type JvmSessionStatus = 'idle' | 'running' | 'unavailable' | 'disposed';

/** 一次会话渲染的结果；错误已按统一文案表分类 */
export type SessionRenderResult =
  | { status: 'ok'; svg: string }
  | { status: 'error'; error: RenderError };

/** 会话依赖与配置 */
export interface JvmSessionOptions {
  runner: ProcessRunner;
  clock: Clock;
  /** java 可执行文件；空字符串由装配层替换为 PATH 中的 java */
  javaCommand: string;
  jarPath: string;
  timeoutMs?: number;
  /** 重启窗口：窗口内只自动重启一次（默认 60s） */
  restartWindowMs?: number;
}

type FrameOutcome =
  | { type: 'frame'; svg: string }
  | { type: 'timeout'; detail: string }
  | { type: 'crash'; detail: string; restartAllowed: boolean }
  | { type: 'spawn'; kind: RenderErrorKind; detail: string }
  | { type: 'desync'; detail: string }
  | { type: 'disposed' };

interface PendingFrame {
  resolve: (outcome: FrameOutcome) => void;
  timer: number;
}

/** 描述非预期退出，供 detail 使用；createError 会再做脱敏与截断 */
function describeExit(info: ProcessExitInfo): string {
  const parts = [`退出码 ${info.code ?? 'null'}`];
  if (info.signal) parts.push(`信号 ${info.signal}`);
  if (info.error) parts.push(info.error.message);
  return parts.join('，');
}

/**
 * 是否值得等待 stderr 定位：真实 PlantUML 错误图带版本/欢迎语或 `[From string (line N)]`。
 * 合成或极小 SVG 不等待，避免影响测试与正常渲染延迟。
 */
function needsStderrSettle(svg: string): boolean {
  return /welcome to plantuml|plantuml version|\[\s*from\s+string\s*\(\s*line\s+\d+/i.test(svg);
}

/** 常驻 PlantUML JVM 会话：懒启动、单帧超时、崩溃自动重启一次、失步熔断；进程交互全部走注入的 ProcessRunner。 */
export class PlantumlJvmSession {
  private readonly runner: ProcessRunner;
  private readonly clock: Clock;
  private readonly javaCommand: string;
  private readonly jarPath: string;
  private readonly timeoutMs: number;
  private readonly restartWindowMs: number;

  private handle: ProcessHandle | null = null;
  /** 句柄代数：重建后旧句柄的迟到事件一律忽略 */
  private generation = 0;
  private readonly reader = new SvgFrameReader();
  private stderrTail = '';
  /** 已写入 stdin 的累计行数；stderr 的 `Error line N` 是 pipe 流累计行号 */
  private stdinLines = 0;
  private pending: PendingFrame | null = null;
  private unavailable = false;
  private disposed = false;
  private lastFailure: RenderError | undefined;
  private crashCount = 0;
  private lastCrashAt: number | null = null;

  constructor(options: JvmSessionOptions) {
    this.runner = options.runner;
    this.clock = options.clock;
    this.javaCommand = options.javaCommand;
    this.jarPath = options.jarPath;
    this.timeoutMs = options.timeoutMs ?? PIPE_TIMEOUT_MS;
    this.restartWindowMs = options.restartWindowMs ?? 60_000;
  }

  get status(): JvmSessionStatus {
    if (this.disposed) return 'disposed';
    if (this.unavailable) return 'unavailable';
    return this.handle ? 'running' : 'idle';
  }

  /** 最近一次失败诊断；reset 后由新会话自然清空 */
  get lastError(): RenderError | undefined {
    return this.lastFailure;
  }

  /** 渲染一张图；崩溃时自动重启并重放一次，超时/失步只重启不重放 */
  async render(source: string): Promise<SessionRenderResult> {
    if (this.disposed) {
      return { status: 'error', error: createError('unexpected', '渲染内核已释放') };
    }
    if (this.unavailable) {
      return { status: 'error', error: this.lastFailure ?? createError('process-unavailable') };
    }
    const text = normalizeDiagramSource(source);
    if (!text) {
      return { status: 'error', error: createError('syntax') };
    }
    const frame = `${text}\n`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      // 当前帧首行在 pipe 流中的偏移；进程已失效（崩溃重放）时从 0 重新计数
      const lineOffset = this.handle ? this.stdinLines : 0;
      const outcome = await this.runFrame(frame, this.timeoutMs);
      switch (outcome.type) {
        case 'frame': {
          if (!isSvgText(outcome.svg)) {
            this.hardKill();
            return { status: 'error', error: createError('protocol-desync', '输出缺少 <svg 标签') };
          }
          // 真实错误图会先于 stderr 到达：仅对真实错误图等待 stderr 收敛，避免拖慢普通/合成帧
          if (needsStderrSettle(outcome.svg)) await this.settleStderr();
          const syntax = resolveSyntaxHint({
            svg: outcome.svg, stderr: this.stderrTail, lineOffset, source: text,
          });
          if (syntax) {
            this.crashCount = 0;
            const snippet = syntax.line ? sourceLineAt(text, syntax.line) : null;
            return { status: 'error', error: createSyntaxError(syntax, snippet) };
          }
          this.crashCount = 0;
          return { status: 'ok', svg: outcome.svg };
        }
        case 'timeout':
          return { status: 'error', error: createError('timeout', outcome.detail) };
        case 'spawn': {
          const error = createError(outcome.kind, outcome.detail);
          this.lastFailure = error;
          if (outcome.kind === 'java-missing' || outcome.kind === 'java-not-executable') {
            this.unavailable = true;
          }
          return { status: 'error', error };
        }
        case 'desync':
          return { status: 'error', error: createError('protocol-desync', outcome.detail) };
        case 'disposed':
          return { status: 'error', error: createError('unexpected', '渲染内核已释放') };
        case 'crash': {
          if (outcome.restartAllowed && attempt === 0) {
            // 自动重启并重放一次；预算已由 onExit 记账
            continue;
          }
          this.unavailable = true;
          const error = createError('process-unavailable', outcome.detail);
          this.lastFailure = error;
          return { status: 'error', error };
        }
      }
    }
    return { status: 'error', error: createError('process-unavailable') };
  }

  /** 预热：验证分帧协议并摊薄冷启动；失败即熔断，不进入重启循环 */
  async warmup(timeoutMs: number = WARMUP_TIMEOUT_MS): Promise<SessionRenderResult> {
    if (this.disposed) {
      return { status: 'error', error: createError('unexpected', '渲染内核已释放') };
    }
    if (this.unavailable) {
      return { status: 'error', error: this.lastFailure ?? createError('process-unavailable') };
    }
    const outcome = await this.runFrame(`${WARMUP_SOURCE}\n`, timeoutMs);
    if (outcome.type === 'frame') {
      this.crashCount = 0;
      return { status: 'ok', svg: outcome.svg };
    }
    this.hardKill();
    const error =
      outcome.type === 'spawn'
        ? createError(outcome.kind, outcome.detail)
        : outcome.type === 'timeout'
          ? createError('timeout', outcome.detail)
          : outcome.type === 'desync'
            ? createError('protocol-desync', outcome.detail)
            : createError('process-unavailable', outcome.type === 'crash' ? outcome.detail : undefined);
    this.unavailable = true;
    this.lastFailure = error;
    return { status: 'error', error };
  }

  /** 终止进程并释放挂起请求；之后会话不可复用（reset 会重建实例） */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      this.clock.clearTimeout(pending.timer);
      pending.resolve({ type: 'disposed' });
    }
    const handle = this.handle;
    this.handle = null;
    this.generation += 1;
    this.reader.reset();
    if (handle) {
      // 首选 EOF 自愈；插件卸载不再等待 500ms，直接 kill 兜底避免残留进程
      try {
        handle.end();
      } catch {
        // 忽略关闭失败
      }
      try {
        handle.kill();
      } catch {
        // 忽略 kill 失败
      }
    }
  }

  // -------------------------------------------------------------------------
  // 进程与分帧
  // -------------------------------------------------------------------------

  private ensureHandle(): ProcessHandle {
    if (this.handle) return this.handle;
    const generation = this.generation + 1;
    this.generation = generation;
    this.stderrTail = '';
    this.stdinLines = 0;
    this.reader.reset();

    const handle = this.runner.spawn({
      command: this.javaCommand,
      args: buildJavaArgs(this.jarPath),
    });
    this.handle = handle;

    handle.onStdout((chunk) => {
      if (generation === this.generation) this.onStdout(chunk);
    });
    handle.onStderr((chunk) => {
      if (generation === this.generation) this.appendStderr(chunk.toString('utf8'));
    });
    handle.onError((err) => {
      if (generation === this.generation) this.onSpawnError(err);
    });
    handle.onExit((info) => {
      if (generation === this.generation) this.onExit(info);
    });
    return handle;
  }

  private runFrame(text: string, timeoutMs: number): Promise<FrameOutcome> {
    if (this.pending) {
      // 队列保证串行；走到这里说明调用方违约，按不可用处理
      return Promise.resolve({
        type: 'spawn',
        kind: 'process-unavailable',
        detail: '渲染进程仍有未完成的请求',
      });
    }
    let handle: ProcessHandle;
    try {
      handle = this.ensureHandle();
    } catch (err) {
      return Promise.resolve({
        type: 'spawn',
        kind: classifySpawnError(err),
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    return new Promise<FrameOutcome>((resolve) => {
      const timer = this.clock.setTimeout(() => {
        // 超时必须 kill：迟到帧会被下一请求误读为自身结果
        this.hardKill();
        this.finishPending({ type: 'timeout', detail: `超过 ${timeoutMs}ms 未出图` });
        this.restartEagerly();
      }, timeoutMs);
      this.pending = { resolve, timer };
      // stderr 环形缓冲只服务当前请求，避免上一帧的错误标记污染下一帧
      this.stderrTail = '';
      try {
        handle.write(text);
        // 按换行符个数累计行偏移（每行以 \n 结束），供下一帧把 stderr 行号换算为图内相对行号
        this.stdinLines += text.match(/\n/g)?.length ?? 0;
      } catch (err) {
        this.hardKill();
        this.finishPending({
          type: 'spawn',
          kind: classifySpawnError(err),
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  private finishPending(outcome: FrameOutcome): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.clock.clearTimeout(pending.timer);
    pending.resolve(outcome);
  }

  private onStdout(chunk: Buffer): void {
    if (!this.pending) {
      // 没有请求时的输出只能来自超时残留，直接丢弃
      return;
    }
    const result = this.reader.push(chunk);
    if (result.desync) {
      this.hardKill();
      this.finishPending({ type: 'desync', detail: '渲染输出无法成帧（帧超限或不是 SVG）' });
      return;
    }
    if (result.frames.length === 0) return;
    if (result.frames.length > 1) {
      this.hardKill();
      this.finishPending({ type: 'desync', detail: '一次请求返回了多个 SVG 帧' });
      return;
    }
    // 一帧只服务一个请求；残留字节必须丢弃，避免被下一请求误读
    this.reader.reset();
    this.finishPending({ type: 'frame', svg: result.frames[0] });
  }

  private appendStderr(text: string): void {
    this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_BYTES);
  }

  /** 等待 stderr 写满当前错误块：连续两步长度不变即视为收敛；只在已出错误图时调用，避免拖慢正常渲染。 */
  private async settleStderr(): Promise<void> {
    let previous = this.stderrTail.length;
    for (let waited = 0; waited < STDERR_SETTLE_MAX_MS; waited += STDERR_SETTLE_STEP_MS) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, STDERR_SETTLE_STEP_MS);
      });
      const current = this.stderrTail.length;
      if (current > 0 && current === previous) return;
      previous = current;
    }
  }

  private onSpawnError(err: Error): void {
    this.handle = null;
    this.generation += 1;
    this.reader.reset();
    const kind = classifySpawnError(err);
    if (kind !== 'process-unavailable') {
      // ENOENT / EACCES：不进入重启循环，直接熔断并保留诊断
      this.unavailable = true;
      this.lastFailure = createError(kind, err.message);
      this.finishPending({ type: 'spawn', kind, detail: err.message });
      return;
    }
    // 其它管道错误（如 EPIPE）说明进程已坏：按崩溃处理，允许一次重启重放
    if (!this.pending) return;
    const now = this.clock.now();
    const withinWindow =
      this.lastCrashAt !== null && now - this.lastCrashAt <= this.restartWindowMs;
    this.crashCount = withinWindow ? this.crashCount + 1 : 1;
    this.lastCrashAt = now;
    this.finishPending({
      type: 'crash',
      detail: err.message,
      restartAllowed: this.crashCount === 1,
    });
  }

  private onExit(info: ProcessExitInfo): void {
    this.handle = null;
    this.generation += 1;
    this.reader.reset();
    if (this.disposed) {
      this.finishPending({ type: 'disposed' });
      return;
    }
    if (!this.pending) {
      // 空闲时退出不计入崩溃预算：下一次渲染会重新 spawn
      return;
    }
    const now = this.clock.now();
    const withinWindow =
      this.lastCrashAt !== null && now - this.lastCrashAt <= this.restartWindowMs;
    this.crashCount = withinWindow ? this.crashCount + 1 : 1;
    this.lastCrashAt = now;
    const detail = this.stderrTail
      ? `${describeExit(info)}；stderr：${this.stderrTail}`
      : describeExit(info);
    this.finishPending({
      type: 'crash',
      detail,
      restartAllowed: this.crashCount === 1,
    });
  }

  /** 立即失效当前句柄；随后事件一律忽略 */
  private hardKill(): void {
    const handle = this.handle;
    this.handle = null;
    this.generation += 1;
    this.reader.reset();
    if (!handle) return;
    try {
      handle.kill();
    } catch {
      // 忽略 kill 失败
    }
  }

  /** 超时后主动重建进程，把下一次请求的冷启动成本提前摊掉 */
  private restartEagerly(): void {
    if (this.disposed || this.unavailable) return;
    try {
      this.ensureHandle();
    } catch {
      // 重建失败留待下一次 render 分类上报
    }
  }
}
