/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供串行渲染队列：同 ownerKey 最新优先、同源码合并、序号门与中止语义。
 */

/** 取消原因；与 RenderCancelled.reason 对齐 */
export type QueueCancelReason = 'superseded' | 'aborted' | 'disposed';

/**
 * 队列结果。队列本身不构造 RenderError：
 * busy 由门面层映射为错误，failed 由门面层 normalize。
 */
export type QueueOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'cancelled'; reason: QueueCancelReason }
  | { status: 'busy' }
  | { status: 'failed'; error: unknown };

/** 一个待执行任务；run 在出队时调用，必须自行完成缓存写入 */
export interface QueueTask<T> {
  ownerKey: string;
  seq: number;
  /** 相同 dedupeKey（缓存 key）的待执行请求合并为一次执行 */
  dedupeKey?: string;
  signal?: AbortSignal;
  run: () => Promise<T>;
}

/** 队列配置 */
export interface QueueOptions {
  /** 待执行请求上限；超出后新请求立即返回 busy */
  maxPending?: number;
}

/** 默认待执行上限；超出后新请求立即返回 busy */
export const DEFAULT_MAX_PENDING = 64;

/** 队列门面 */
export interface RenderQueue {
  enqueue<T>(task: QueueTask<T>): Promise<QueueOutcome<T>>;
  /** 待执行条目数（不含在飞请求） */
  readonly pendingCount: number;
  /** 是否有在飞请求 */
  readonly running: boolean;
  /** 设置变更：清空待执行、重置序号记录；在飞请求结束后按 aborted 返回 */
  reset(): void;
  /** 插件卸载：所有请求（含在飞）返回 cancelled:disposed */
  dispose(): void;
}

interface Waiter<T> {
  ownerKey: string;
  seq: number;
  signal?: AbortSignal;
  done: boolean;
  resolve: (outcome: QueueOutcome<T>) => void;
  onAbort?: () => void;
}

interface PendingEntry {
  dedupeKey?: string;
  run: () => Promise<unknown>;
  waiters: Array<Waiter<unknown>>;
}

/** 在 waiter 上移除 abort 监听并交付结果；重复调用安全 */
function settle<T>(waiter: Waiter<T>, outcome: QueueOutcome<T>): void {
  if (waiter.done) return;
  waiter.done = true;
  if (waiter.signal && waiter.onAbort) {
    waiter.signal.removeEventListener('abort', waiter.onAbort);
  }
  waiter.resolve(outcome);
}

/**
 * 创建串行队列。
 *
 * 不变式：
 * 1. 同一时刻最多 1 个 in-flight；
 * 2. 同 ownerKey 的待执行请求被新请求取代，旧的立即 cancelled:superseded；
 * 3. 出队时再次校验序号，seq < latestSeq(ownerKey) 直接取消，不触碰渲染后端；
 * 4. 在飞请求不中断（pipe 无取消语义），结果照常返回；
 * 5. 相同 dedupeKey 的请求共享一次执行。
 */
export function createQueue(options: QueueOptions = {}): RenderQueue {
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
  let pending: PendingEntry[] = [];
  /** 当前在飞条目：同源码请求在出队后仍可合并到它上面 */
  let current: PendingEntry | null = null;
  let latestSeq = new Map<string, number>();
  let running = false;
  let disposed = false;
  /** reset 代数：在飞请求跨代后按 aborted 返回 */
  let generation = 0;

  let fireDispose: () => void = () => undefined;
  const disposeSignal = new Promise<'disposed'>((resolve) => {
    fireDispose = () => resolve('disposed');
  });

  const settlePendingAsDisposed = (): void => {
    const entries = pending;
    pending = [];
    for (const entry of entries) {
      for (const waiter of entry.waiters) {
        settle(waiter, { status: 'cancelled', reason: 'disposed' });
      }
    }
  };

  const pump = async (): Promise<void> => {
    if (running || disposed) return;
    running = true;
    try {
      while (!disposed) {
        const entry = pending.shift();
        if (!entry) break;
        const entryGeneration = generation;
        current = entry;

        // 出队前序号门：已被更新请求取代的 waiter 不再占用后端
        const kept: Array<Waiter<unknown>> = [];
        for (const waiter of entry.waiters) {
          if (waiter.done) continue;
          const latest = latestSeq.get(waiter.ownerKey);
          if (latest !== undefined && waiter.seq < latest) {
            settle(waiter, { status: 'cancelled', reason: 'superseded' });
          } else {
            kept.push(waiter);
          }
        }
        entry.waiters = kept;
        if (kept.length === 0) {
          current = null;
          continue;
        }

        const result = await Promise.race([
          entry.run().then(
            (value) => ({ type: 'value' as const, value }),
            (error: unknown) => ({ type: 'error' as const, error }),
          ),
          disposeSignal.then(() => ({ type: 'disposed' as const })),
        ]);

        for (const waiter of entry.waiters) {
          if (waiter.done) continue;
          if (result.type === 'disposed' || disposed) {
            settle(waiter, { status: 'cancelled', reason: 'disposed' });
          } else if (entryGeneration !== generation) {
            settle(waiter, { status: 'cancelled', reason: 'aborted' });
          } else if (waiter.signal?.aborted) {
            settle(waiter, { status: 'cancelled', reason: 'aborted' });
          } else if (result.type === 'error') {
            settle(waiter, { status: 'failed', error: result.error });
          } else {
            settle(waiter, { status: 'ok', value: result.value });
          }
        }

        current = null;
        if (result.type === 'disposed') break;
      }
    } finally {
      running = false;
    }
    // 竞态兜底：入队可能发生在 running 置回 false 之前的空档
    if (!disposed && pending.length > 0) void pump();
  };

  const enqueue = <T>(task: QueueTask<T>): Promise<QueueOutcome<T>> => {
    if (disposed) {
      return Promise.resolve({ status: 'cancelled', reason: 'disposed' });
    }
    const latest = latestSeq.get(task.ownerKey);
    if (latest !== undefined && task.seq < latest) {
      return Promise.resolve({ status: 'cancelled', reason: 'superseded' });
    }
    latestSeq.set(task.ownerKey, Math.max(latest ?? 0, task.seq));
    if (task.signal?.aborted) {
      return Promise.resolve({ status: 'cancelled', reason: 'aborted' });
    }

    const result = new Promise<QueueOutcome<T>>((resolve) => {
      const waiter: Waiter<unknown> = {
        ownerKey: task.ownerKey,
        seq: task.seq,
        signal: task.signal,
        done: false,
        resolve: (outcome) => resolve(outcome as QueueOutcome<T>),
      };

      // 同 ownerKey 的待执行请求被新请求取代（只取消这个 waiter）
      for (let index = pending.length - 1; index >= 0; index -= 1) {
        const entry = pending[index];
        const waiterIndex = entry.waiters.findIndex(
          (existing) => !existing.done && existing.ownerKey === task.ownerKey,
        );
        if (waiterIndex < 0) continue;
        const replaced = entry.waiters.splice(waiterIndex, 1)[0];
        settle(replaced, { status: 'cancelled', reason: 'superseded' });
        if (entry.waiters.length === 0) pending.splice(index, 1);
      }

      // 相同源码合并：挂到已有待执行或在飞条目，避免重复占用 JVM
      let entry = task.dedupeKey
        ? (pending.find((candidate) => candidate.dedupeKey === task.dedupeKey) ??
          (current && current.dedupeKey === task.dedupeKey ? current : undefined))
        : undefined;
      if (!entry) {
        if (pending.length >= maxPending) {
          resolve({ status: 'busy' });
          return;
        }
        entry = {
          dedupeKey: task.dedupeKey,
          run: task.run as () => Promise<unknown>,
          waiters: [],
        };
        pending.push(entry);
      }
      entry.waiters.push(waiter);

      if (task.signal) {
        const target = entry;
        waiter.onAbort = () => {
          const entryIndex = pending.indexOf(target);
          if (entryIndex >= 0) {
            const waiterIndex = target.waiters.indexOf(waiter);
            if (waiterIndex >= 0) target.waiters.splice(waiterIndex, 1);
            if (target.waiters.length === 0) pending.splice(entryIndex, 1);
          }
          settle(waiter, { status: 'cancelled', reason: 'aborted' });
        };
        task.signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
    });

    // 入队后立即驱动队列（不能等 promise settle，否则永远不会开始执行）
    void pump();
    return result;
  };

  return {
    enqueue,

    get pendingCount(): number {
      return pending.length;
    },

    get running(): boolean {
      return running;
    },

    reset(): void {
      const entries = pending;
      pending = [];
      current = null;
      for (const entry of entries) {
        for (const waiter of entry.waiters) {
          settle(waiter, { status: 'cancelled', reason: 'aborted' });
        }
      }
      latestSeq = new Map<string, number>();
      generation += 1;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      settlePendingAsDisposed();
      current = null;
      latestSeq.clear();
      generation += 1;
      fireDispose();
    },
  };
}
