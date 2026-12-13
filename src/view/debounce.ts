/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供按代码块归属键独立计时的尾部防抖器（默认 300ms、可单次覆盖），支持保存时 flush 与可注入定时器。
 */

/** 停止输入到发起渲染的默认合并窗口 */
export const DEFAULT_DEBOUNCE_MS = 300;

/** 浮窗实时预览合并窗口：持续输入不断重排，停顿 500ms 后才渲染一次 */
export const FLOATING_DEBOUNCE_MS = 500;

/**
 * 最小定时器接口；单测注入 ManualClock，生产使用系统定时器。
 * 句柄类型用 unknown，兼容浏览器 number 与 Node Timeout 对象。
 */
export interface TimerApi {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** 默认定时器：只在调用时读取全局对象，便于在无 DOM 环境下加载模块 */
export const SYSTEM_TIMERS: TimerApi = {
  setTimeout(callback, delayMs) {
    return globalThis.setTimeout(callback, delayMs);
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]);
  },
};

/** 防抖器配置 */
export interface DebouncerOptions {
  /** 合并窗口，默认 300ms */
  delayMs?: number;
  /** 定时器实现，默认系统定时器 */
  timers?: TimerApi;
}

/** 每个归属键只保留最后一次任务（latest-wins） */
interface PendingEntry {
  handle: unknown;
  task: () => void;
}

/**
 * 按 ownerKey 独立计时的尾部防抖器。
 *
 * - `schedule` 重排同一个 key 的定时器，窗口内多次调用只执行最后一次；
 * - `flush` 立即执行挂起任务，供 Ctrl+S / 保存强制刷新；
 * - `dispose` 清空全部定时器，避免卸载后回调继续写 DOM。
 */
export class Debouncer {
  private readonly delay: number;
  private readonly timers: TimerApi;
  private readonly entries = new Map<string, PendingEntry>();
  private disposed = false;

  constructor(options: DebouncerOptions = {}) {
    this.delay = Math.max(0, options.delayMs ?? DEFAULT_DEBOUNCE_MS);
    this.timers = options.timers ?? SYSTEM_TIMERS;
  }

  /** 当前合并窗口（毫秒） */
  get delayMs(): number {
    return this.delay;
  }

  /** 调度一次任务；同一 key 的旧任务被取消并替换；delayMs 可单次覆盖构造默认值 */
  schedule(ownerKey: string, task: () => void, delayMs?: number): void {
    if (this.disposed) return;

    const previous = this.entries.get(ownerKey);
    if (previous) this.timers.clearTimeout(previous.handle);

    const delay = delayMs === undefined ? this.delay : Math.max(0, delayMs);
    const entry: PendingEntry = { handle: undefined, task };
    entry.handle = this.timers.setTimeout(() => {
      // 先移除再执行：任务内部若再次 schedule，应成为新的挂起项
      this.entries.delete(ownerKey);
      this.run(entry.task);
    }, delay);
    this.entries.set(ownerKey, entry);
  }

  /**
   * 立即执行挂起任务。
   * 传 ownerKey 只刷新该块；省略则刷新全部（插件级 Ctrl+S 路径）。
   */
  flush(ownerKey?: string): void {
    if (this.disposed) return;

    if (ownerKey !== undefined) {
      const entry = this.entries.get(ownerKey);
      if (!entry) return;
      this.entries.delete(ownerKey);
      this.timers.clearTimeout(entry.handle);
      this.run(entry.task);
      return;
    }

    const snapshot = Array.from(this.entries.entries());
    this.entries.clear();
    for (const [, entry] of snapshot) {
      this.timers.clearTimeout(entry.handle);
      this.run(entry.task);
    }
  }

  /** 取消单个 key 的挂起任务 */
  cancel(ownerKey: string): void {
    const entry = this.entries.get(ownerKey);
    if (!entry) return;
    this.entries.delete(ownerKey);
    this.timers.clearTimeout(entry.handle);
  }

  /** 取消全部挂起任务（不改变 disposed 标记） */
  cancelAll(): void {
    for (const [, entry] of this.entries) this.timers.clearTimeout(entry.handle);
    this.entries.clear();
  }

  hasPending(ownerKey: string): boolean {
    return this.entries.has(ownerKey);
  }

  pendingCount(): number {
    return this.entries.size;
  }

  /** 所有挂起键；组合开始时用于逐个恢复空闲态 */
  pendingKeys(): string[] {
    return Array.from(this.entries.keys());
  }

  /** 卸载：清空定时器并拒绝后续调度 */
  dispose(): void {
    this.disposed = true;
    this.cancelAll();
  }

  /** 单个任务失败不应阻断其他代码块的刷新 */
  private run(task: () => void): void {
    try {
      task();
    } catch {
      // UI 回调异常在此吞掉：刷新链路不能因一个块出错而整体中断
    }
  }
}
