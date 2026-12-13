/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 组合缓存、串行队列与 JVM 会话，向 UI 暴露永不 reject 的 Renderer 门面。
 */

import type { DiagramFormat, EnvReport, PlantumlSettings, ProcessRunner, RenderError, RenderOptions, RenderRequest, RenderResult, Renderer } from '../types';
import { cacheKey, createRenderCache, type RenderCache } from './cache';
import type { DiskCache } from './disk-cache';
import { createError, normalize } from './errors';
import { normalizeDiagramSource } from './pipe-protocol';
import { debug } from '../diagnostics/logger';
import { PlantumlJvmSession } from './process';
import type { Clock, FileProbe } from './probe';
import { probeJava, probeJar } from './probe';
import { createQueue, type RenderQueue } from './queue';

/** 渲染器只关心路径配置，不依赖 Obsidian 的 Plugin 实例 */
export type RenderConfig = Pick<PlantumlSettings, 'jarPath' | 'javaPath'>;

/** 设置可以传对象，也可以传 getter（便于设置变更后即时生效） */
export type RenderConfigSource = RenderConfig | (() => RenderConfig);

/** 渲染内核的可注入依赖；生产在 main.ts 装配，测试全部使用替身 */
export interface RendererDeps {
  runner: ProcessRunner;
  clock: Clock;
  probe: FileProbe;
  /** 同步磁盘缓存；缺省时 peek 只查内存索引 */
  diskCache?: DiskCache;
}

/** 空配置：diagnose 读取 settings 抛错时的兜底 */
const EMPTY_CONFIG: RenderConfig = { jarPath: '', javaPath: '' };

/** 内存 peek 索引的条目上限：防止长时间编辑导致按源码无界增长 */
const MEMORY_INDEX_LIMIT = 100;

/** 内存 peek 索引 key：格式 + 归一化源码，与磁盘 key 的材料保持一致 */
function indexKey(format: DiagramFormat, normalizedSource: string): string {
  return `${format}\u0000${normalizedSource}`;
}

/** 把 jar 探测失败的原因转成可读 detail（不含用户源码） */
function describeJarProblem(problem?: string): string | undefined {
  switch (problem) {
    case 'not-configured':
      return 'jarPath 为空';
    case 'missing':
      return 'jar 文件不存在';
    case 'not-file':
      return 'jar 路径不是文件';
    case 'empty':
      return 'jar 文件为空';
    default:
      return undefined;
  }
}

/**
 * 创建渲染门面。
 *
 * 流程：校验配置 → 缓存 → 串行队列（序号门 / 同源码合并）→ 常驻 JVM → 错误分类。
 * `render()` 永不 reject；任何内部异常都收敛为 RenderFailure。
 */
export function createRenderer(
  settings: RenderConfigSource,
  deps: RendererDeps,
): Renderer {
  const queue: RenderQueue = createQueue();
  const cache: RenderCache = createRenderCache();
  const diskCache = deps.diskCache;
  /**
   * 归一化源码 → SVG 的同步索引：挂载/导出路径不探测 jar、不算指纹，直接命中。
   * 与 LRU 缓存互补：LRU 的 key 含 jar 指纹，peek 无法在同步路径复现。
   */
  const memoryIndex = new Map<string, string>();

  /** 渲染成功与缓存命中都要同步落到内存索引与磁盘，保证 peek 可复用 */
  const remember = (source: string, format: DiagramFormat, svg: string): void => {
    if (!svg) return;
    const key = indexKey(format, source);
    memoryIndex.delete(key);
    memoryIndex.set(key, svg);
    if (memoryIndex.size > MEMORY_INDEX_LIMIT) {
      const oldest = memoryIndex.keys().next();
      if (!oldest.done) memoryIndex.delete(oldest.value);
    }
    diskCache?.setSync(source, format, svg);
  };

  let session: PlantumlJvmSession | null = null;
  let sessionKey = '';
  let disposed = false;
  let lastError: RenderError | undefined;

  const readConfig = (): RenderConfig => {
    try {
      return typeof settings === 'function' ? settings() : settings;
    } catch {
      return EMPTY_CONFIG;
    }
  };

  /** 复用同配置的会话；jar/java 变化时重建，避免旧进程继续被使用 */
  const getSession = (config: RenderConfig): PlantumlJvmSession => {
    const javaCommand = config.javaPath.trim() || 'java';
    const key = `${javaCommand}\u0000${config.jarPath}`;
    if (session && sessionKey === key && session.status !== 'disposed') {
      return session;
    }
    if (session) {
      void session.dispose();
    }
    session = new PlantumlJvmSession({
      runner: deps.runner,
      clock: deps.clock,
      javaCommand,
      jarPath: config.jarPath,
    });
    sessionKey = key;
    return session;
  };

  const render = async (
    req: RenderRequest,
    opts?: RenderOptions,
  ): Promise<RenderResult> => {
    const startedAt = deps.clock.now();
    const stage = opts?.onStage;

    try {
      if (disposed) {
        return { status: 'cancelled', seq: req.seq, reason: 'disposed' };
      }
      const source = normalizeDiagramSource(req.source);
      if (!source) {
        lastError = createError('syntax', '代码块为空');
        stage?.('done');
        return { status: 'error', seq: req.seq, error: lastError };
      }
      if (opts?.signal?.aborted) {
        return { status: 'cancelled', seq: req.seq, reason: 'aborted' };
      }

      const config = readConfig();
      if (!config.jarPath.trim()) {
        lastError = createError('config-jar-missing', describeJarProblem('not-configured'));
        stage?.('done');
        return { status: 'error', seq: req.seq, error: lastError };
      }

      const jar = await probeJar(deps.probe, config.jarPath);
      if (!jar.ok) {
        lastError = createError('config-jar-missing', describeJarProblem(jar.problem));
        stage?.('done');
        return { status: 'error', seq: req.seq, error: lastError };
      }
      if (opts?.signal?.aborted) {
        return { status: 'cancelled', seq: req.seq, reason: 'aborted' };
      }

      const key = cacheKey({
        source,
        format: req.format,
        jarSize: jar.size,
        jarMtimeMs: jar.mtimeMs,
      });
      const cached = cache.get(key);
      if (cached) {
        remember(source, req.format, cached.svg);
        stage?.('cache-hit');
        stage?.('done');
        return {
          status: 'ok',
          svg: cached.svg,
          seq: req.seq,
          cacheHit: true,
          elapsedMs: Math.max(0, deps.clock.now() - startedAt),
        };
      }

      stage?.('queued');
      const outcome = await queue.enqueue({
        ownerKey: req.ownerKey,
        seq: req.seq,
        dedupeKey: key,
        signal: opts?.signal,
        // 缓存写入放在 run 内：即使结果因被取代而不展示，产物仍然有效
        run: async () => {
          stage?.('started');
          const active = getSession(config);
          const result = await active.render(source);
          if (result.status === 'ok') {
            cache.set(key, { svg: result.svg, seq: req.seq, createdAt: deps.clock.now() });
            remember(source, req.format, result.svg);
          }
          return result;
        },
      });

      if (outcome.status === 'cancelled') {
        return { status: 'cancelled', seq: req.seq, reason: outcome.reason };
      }
      if (outcome.status === 'busy') {
        lastError = createError('busy');
        stage?.('done');
        return { status: 'error', seq: req.seq, error: lastError };
      }
      if (outcome.status === 'failed') {
        lastError = normalize(outcome.error);
        stage?.('done');
        return { status: 'error', seq: req.seq, error: lastError };
      }
      if (outcome.value.status === 'error') {
        lastError = outcome.value.error;
        stage?.('done');
        return { status: 'error', seq: req.seq, error: lastError };
      }

      stage?.('done');
      return {
        status: 'ok',
        svg: outcome.value.svg,
        seq: req.seq,
        cacheHit: false,
        elapsedMs: Math.max(0, deps.clock.now() - startedAt),
      };
    } catch (err) {
      // 最后一道保险：render() 的契约是永不 reject
      const error = normalize(err);
      lastError = error;
      stage?.('done');
      return { status: 'error', seq: req.seq, error };
    }
  };

  const reset = async (): Promise<void> => {
    // 先让在飞请求跨代，再 kill 进程，保证结果是 cancelled:aborted
    queue.reset();
    cache.clear();
    memoryIndex.clear();
    diskCache?.clear();
    lastError = undefined;
    const active = session;
    session = null;
    sessionKey = '';
    if (active) await active.dispose();
  };

  return {
    render,

    peek(input: { source: string; format: DiagramFormat }): string | null {
      try {
        const source = normalizeDiagramSource(input.source);
        if (!source) {
          debug('render:peek', { format: input.format, hit: false, reason: 'empty' });
          return null;
        }
        const key = indexKey(input.format, source);
        const memory = memoryIndex.get(key);
        if (memory) {
          debug('render:peek', { format: input.format, hit: true, cache: 'memory' });
          return memory;
        }
        const disk = diskCache?.getSync(source, input.format) ?? null;
        debug('render:peek', { format: input.format, hit: disk !== null, cache: 'disk' });
        // 磁盘命中回填内存：同一会话后续挂载不再触碰文件
        if (disk) memoryIndex.set(key, disk);
        return disk;
      } catch {
        // peek 是展示增强能力：任何异常都按未命中处理，不得影响挂载
        return null;
      }
    },

    async warmup(): Promise<void> {
      if (disposed) return;
      const config = readConfig();
      if (!config.jarPath.trim()) return;
      try {
        const jar = await probeJar(deps.probe, config.jarPath);
        if (!jar.ok) {
          lastError = createError('config-jar-missing', describeJarProblem(jar.problem));
          return;
        }
        const result = await getSession(config).warmup();
        if (result.status === 'error') lastError = result.error;
      } catch (err) {
        // 预热失败只记诊断，不抛、不弹窗
        lastError = normalize(err);
      }
    },

    reset,

    clearCache(): void {
      cache.clear();
      memoryIndex.clear();
      diskCache?.clear();
    },

    async diagnose(): Promise<EnvReport> {
      const config = readConfig();
      const jarPath = config.jarPath.trim();
      let jar: EnvReport['jar'] = {
        configured: false,
        path: config.jarPath,
        exists: false,
        size: 0,
        mtimeMs: 0,
      };
      if (jarPath) {
        try {
          const probed = await probeJar(deps.probe, config.jarPath);
          jar = {
            configured: probed.configured,
            path: probed.path,
            exists: probed.exists,
            size: probed.size,
            mtimeMs: probed.mtimeMs,
          };
        } catch {
          // 探测异常等价于 jar 不可用
        }
      }
      const javaCommand = config.javaPath.trim() || 'java';
      const javaResult = await probeJava(deps.runner, deps.clock, javaCommand);
      const report: EnvReport = {
        jar,
        java: {
          command: javaCommand,
          found: javaResult.found,
          ...(javaResult.version ? { version: javaResult.version } : {}),
          ...(javaResult.error ? { error: javaResult.error } : {}),
        },
        ok: jar.configured && jar.exists && jar.size > 0 && javaResult.found,
        ...(lastError ? { lastError } : {}),
      };
      return report;
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      queue.dispose();
      cache.clear();
      // 只清内存：磁盘缓存留给下次加载复用，避免每次退出都丢图
      memoryIndex.clear();
      const active = session;
      session = null;
      sessionKey = '';
      if (active) await active.dispose();
    },
  };
}
