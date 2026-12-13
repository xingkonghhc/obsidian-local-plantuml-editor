/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 维护组合输入期间的渲染门禁与延迟队列，按固定顺序在组合结束后补执行。
 */

/** 延迟动作；数组顺序即 flush 执行优先级 */
export type DeferredAction =
  | 'mount'
  | 'notify'
  | 'file-modified'
  | 'refresh'
  | 'editor-sync'
  | 'schedule';

/** flush 顺序：先补挂载得到 child，再上屏，最后同步编辑器与补调度 */
const ORDER: DeferredAction[] = [
  'mount',
  'notify',
  'file-modified',
  'refresh',
  'editor-sync',
  'schedule',
];

/** 队列上限：异常场景下防止无限增长 */
const MAX_DEFERRED = 256;
/** 最多两轮：第一轮可能重新排入 schedule/editor-sync */
const MAX_ROUNDS = 2;

interface DeferredTask {
  action: DeferredAction;
  key: string;
  run: () => void;
}

/** 一次 flush 的统计；写入 ime:flush 日志 */
export interface FlushStats {
  executed: number;
  dropped: number;
  errors: number;
  remaining: number;
}

/**
 * 组合门：组合输入期间只记录待办，不写 DOM、不发请求。
 * 同一动作同一 key 只保留最后一次，flush 前逐项检查门禁，防止中途再次进入组合。
 */
export class CompositionGate {
  private composing = false;
  private readonly queue = new Map<string, DeferredTask>();
  private dropped = 0;

  /** 是否处于组合输入中 */
  isBlocked(): boolean {
    return this.composing;
  }

  /** 进入组合：关闭渲染写入 */
  begin(): void {
    this.composing = true;
  }

  /** 离开组合：只解除门禁，补执行由 flush 完成 */
  end(): void {
    this.composing = false;
  }

  /** 记录一个待办；同 key 后来者覆盖前者 */
  defer(action: DeferredAction, key: string, run: () => void): void {
    const id = `${action}\u0000${key}`;
    if (this.queue.has(id)) {
      this.dropped += 1;
    } else if (this.queue.size >= MAX_DEFERRED) {
      const oldest = this.queue.keys().next();
      if (!oldest.done) {
        this.queue.delete(oldest.value);
        this.dropped += 1;
      }
    }
    this.queue.delete(id);
    this.queue.set(id, { action, key, run });
  }

  /** 当前待办数量 */
  size(): number {
    return this.queue.size;
  }

  /** 按固定顺序执行待办；执行前重新检查门禁，中途进入组合则剩余任务放回队列 */
  flush(): FlushStats {
    const stats: FlushStats = {
      executed: 0,
      dropped: this.dropped,
      errors: 0,
      remaining: 0,
    };
    for (let round = 0; round < MAX_ROUNDS && this.queue.size > 0; round += 1) {
      const tasks = this.drain();
      let requeued = false;
      for (let index = 0; index < tasks.length; index += 1) {
        if (this.composing) {
          for (const task of tasks.slice(index)) this.requeue(task);
          requeued = true;
          break;
        }
        try {
          tasks[index].run();
          stats.executed += 1;
        } catch {
          // 单个任务失败不得阻断其他块恢复
          stats.errors += 1;
        }
      }
      if (requeued) break;
    }
    stats.remaining = this.queue.size;
    return stats;
  }

  /** 卸载：丢弃全部待办，不执行任何任务 */
  clear(): void {
    this.queue.clear();
  }

  /** 取出全部待办并按动作优先级排序 */
  private drain(): DeferredTask[] {
    const tasks: DeferredTask[] = [];
    for (const action of ORDER) {
      for (const [id, task] of Array.from(this.queue.entries())) {
        if (task.action !== action) continue;
        this.queue.delete(id);
        tasks.push(task);
      }
    }
    return tasks;
  }

  /** 重新入队不增加丢弃计数 */
  private requeue(task: DeferredTask): void {
    this.queue.set(`${task.action}\u0000${task.key}`, task);
  }
}
