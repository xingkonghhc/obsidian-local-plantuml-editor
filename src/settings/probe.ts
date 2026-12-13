/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 编排设置页的环境探测：复用 render/probe 的 Java/jar 检查，并补充 jar 版本校验。
 */

import { NodeFileProbe, parseJavaVersion, probeJar as probeJarFile } from '../render/probe';
import type { FileProbe, JarProblem } from '../render/probe';
import type { ProcessRunner } from '../types';

/** Java 探测状态：区分未安装、无执行权限与一般失败，便于给出不同提示 */
export type JavaProbeState = 'ok' | 'missing' | 'not-executable' | 'timeout' | 'failed';

/** Java 探测结果 */
export interface JavaProbe {
  /** 实际执行的命令：javaPath 或 PATH 中的 java */
  command: string;
  found: boolean;
  state: JavaProbeState;
  version?: string;
  /** 非致命提示，例如版本低于 11 */
  warning?: string;
  /** 诊断用错误文本（已截断） */
  error?: string;
}

/** jar 探测结果 */
export interface JarProbe {
  configured: boolean;
  path: string;
  exists: boolean;
  size: number;
  /** 存在且是文件且非空；只有 ok=true 才允许继续校验/渲染 */
  ok: boolean;
  /** 是否真正执行了 java -jar … -version；jar 不存在或 java 缺失时为 false */
  attempted: boolean;
  version?: string;
  /** 明确错误：未配置 / 文件不存在 / 校验失败 */
  error?: string;
}

/** 一次环境检测的完整结果 */
export interface EnvironmentProbe {
  java: JavaProbe;
  jar: JarProbe;
  ok: boolean;
}

/** 探测选项 */
export interface DetectEnvironmentOptions {
  javaPath: string;
  jarPath: string;
  fileProbe?: FileProbe;
  javaTimeoutMs?: number;
  jarTimeoutMs?: number;
}

/**
 * 依次探测 Java 与 jar。
 * Java 缺失时只做安装提示，不再尝试 `java -jar`；jar 不存在时不执行渲染命令。
 */
export async function detectEnvironment(
  runner: ProcessRunner,
  options: DetectEnvironmentOptions,
): Promise<EnvironmentProbe> {
  const command = options.javaPath.trim() || 'java';
  const javaTimeoutMs = options.javaTimeoutMs ?? 2000;
  const outcome = await runOnce(runner, command, ['-version'], javaTimeoutMs);
  const java = toJavaProbe(command, outcome, javaTimeoutMs);
  const jar = await probeJarArtifact(runner, {
    javaPath: options.javaPath,
    jarPath: options.jarPath,
    javaFound: java.found,
    fileProbe: options.fileProbe ?? new NodeFileProbe(),
    timeoutMs: options.jarTimeoutMs ?? 5000,
  });
  // jar 版本校验失败同样算「环境不可用」，避免界面显示「可用」却渲染失败
  return { java, jar, ok: java.found && jar.ok && !jar.error };
}

/**
 * 把一次性执行结果映射为设置页可展示的状态。
 * 超时/找不到/无权限由运行结果直接判定，不依赖错误文案匹配。
 */
function toJavaProbe(command: string, outcome: RunOutcome, timeoutMs: number): JavaProbe {
  if (!outcome.timedOut && !outcome.error && outcome.code === 0) {
    const version = parseJavaVersion(`${outcome.stdout}\n${outcome.stderr}`);
    if (version) {
      const major = javaMajor(version);
      return {
        command,
        found: true,
        state: 'ok',
        version,
        warning: major !== undefined && major < 11
          ? '检测到较旧的 Java，建议使用 JRE 11 或更高版本（推荐 17）'
          : undefined,
      };
    }
  }

  if (outcome.timedOut) {
    return {
      command,
      found: false,
      state: 'timeout',
      error: `执行 ${command} -version 超时（${timeoutMs}ms）`,
    };
  }

  const error = truncate(outcome.error?.message || firstLine(`${outcome.stdout}\n${outcome.stderr}`)
    || `java -version 退出（${outcome.code ?? outcome.signal ?? '未知'}）`);
  const lower = error.toLowerCase();
  let state: JavaProbeState = 'failed';
  if (lower.includes('enoent') || lower.includes('not found')) {
    state = 'missing';
  } else if (lower.includes('eacces') || lower.includes('eperm') || lower.includes('permission')) {
    state = 'not-executable';
  }
  return { command, found: false, state, error };
}

function javaMajor(version: string | undefined): number | undefined {
  if (!version) return undefined;
  const match = /^(\d+)/.exec(version);
  if (!match) return undefined;
  const major = Number(match[1]);
  if (major !== 1) return major;
  // Java 8 及更早版本形如 1.8.0_381，取次版本号作为主版本
  return Number(/^1\.(\d+)/.exec(version)?.[1] ?? major);
}

interface JarArtifactOptions {
  javaPath: string;
  jarPath: string;
  javaFound: boolean;
  fileProbe: FileProbe;
  timeoutMs: number;
}

const JAR_PROBLEMS: Record<JarProblem, string> = {
  'not-configured': '未配置 plantuml.jar',
  missing: 'jar 文件不存在',
  'not-file': '路径不是文件',
  empty: 'jar 文件为空',
};

/** 校验 jar 存在性；仅在文件可用且 Java 存在时执行 `java -jar … -version` */
async function probeJarArtifact(
  runner: ProcessRunner,
  options: JarArtifactOptions,
): Promise<JarProbe> {
  const checked = await probeJarFile(options.fileProbe, options.jarPath.trim());
  const base: JarProbe = {
    configured: checked.configured,
    path: checked.path,
    exists: checked.exists,
    size: checked.size,
    ok: checked.ok,
    attempted: false,
  };

  if (!checked.ok) {
    return { ...base, error: JAR_PROBLEMS[checked.problem ?? 'missing'] };
  }
  if (!options.javaFound) {
    return { ...base, error: '未检测到 Java，未执行 jar 版本校验' };
  }

  const command = options.javaPath.trim() || 'java';
  const outcome = await runOnce(
    runner,
    command,
    ['-jar', checked.path, '-version'],
    options.timeoutMs,
  );
  const output = `${outcome.stdout}\n${outcome.stderr}`;

  if (outcome.error) {
    return { ...base, attempted: true, error: truncate(outcome.error.message) };
  }
  if (outcome.timedOut) {
    return { ...base, attempted: true, error: `校验超时（${options.timeoutMs}ms）` };
  }
  if (outcome.code !== 0) {
    return {
      ...base,
      attempted: true,
      error: firstLine(output) || `退出码 ${outcome.code}`,
    };
  }

  const version = parsePlantumlVersion(output);
  return {
    ...base,
    attempted: true,
    version,
    error: version ? undefined : '未能解析 PlantUML 版本',
  };
}

// ---------------------------------------------------------------------------
// 一次性子进程执行（带超时）
// ---------------------------------------------------------------------------

interface RunOutcome {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  error?: Error;
  timedOut: boolean;
}

/** 运行一次短命令并收集输出；超时主动 kill，永不 reject */
function runOnce(
  runner: ProcessRunner,
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<RunOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (outcome: RunOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ ...outcome, stdout, stderr });
    };

    try {
      const handle = runner.spawn({ command, args });
      timer = setTimeout(() => {
        // 先落定超时结果再 kill：部分运行器会在 kill 时同步派发 exit，
        // 若顺序相反，超时会被误判为进程退出。
        finish({ code: null, signal: null, stdout: '', stderr: '', timedOut: true });
        try {
          handle.kill();
        } catch {
          // 进程可能已经退出，忽略 kill 失败
        }
      }, timeoutMs);

      handle.onStdout((chunk) => {
        stdout += chunk.toString('utf8');
      });
      handle.onStderr((chunk) => {
        stderr += chunk.toString('utf8');
      });
      handle.onError((error) => {
        finish({ code: null, signal: null, stdout: '', stderr: '', error, timedOut: false });
      });
      handle.onExit((info) => {
        finish({
          code: info.code,
          signal: info.signal,
          stdout: '',
          stderr: '',
          error: info.error,
          timedOut: false,
        });
      });
    } catch (error) {
      finish({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        error: error as Error,
        timedOut: false,
      });
    }
  });
}

function parsePlantumlVersion(output: string): string | undefined {
  return /PlantUML\s+version\s+([^\s(]+)/i.exec(output)?.[1];
}

function firstLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return truncate(line ?? '');
}

function truncate(text: string, max = 200): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max)}…` : single;
}
