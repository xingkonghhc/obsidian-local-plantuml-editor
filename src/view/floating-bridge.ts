/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供 activeBlock 标题/去重比较与浮窗发布桥，隔离 processor 与浮窗契约的细节。
 */

import type { FloatingApi, FloatingBlockRef } from '../types';

/** 浮窗/外部订阅 activeBlock 的回调 */
export type FloatingListener = (block: FloatingBlockRef | null) => void;

function basename(sourcePath: string): string {
  return sourcePath.replace(/\\/g, '/').split('/').pop() || sourcePath || 'PlantUML';
}

/** 例：'diagram.puml · 第 12 行' */
export function blockTitle(sourcePath: string, lineStart: number): string {
  return `${basename(sourcePath)} · 第 ${lineStart + 1} 行`;
}

/** 判断两次推送是否等价；等价时跳过重复的 DOM/浮窗更新 */
export function sameFloatingRef(left: FloatingBlockRef | null, right: FloatingBlockRef): boolean {
  if (!left) return false;
  return left.ownerKey === right.ownerKey
    && left.state === right.state
    && left.svg === right.svg
    && left.source === right.source
    && left.title === right.title
    && (left.error?.kind ?? '') === (right.error?.kind ?? '')
    && (left.error?.message ?? '') === (right.error?.message ?? '')
    && (left.error?.line ?? 0) === (right.error?.line ?? 0)
    && (left.error?.detail ?? '') === (right.error?.detail ?? '');
}

/**
 * 浮窗发布桥：只负责把 activeBlock 推给浮窗与订阅者。
 * 持有原监听集合引用，订阅/退订语义不变；异常在此隔离，不影响内联渲染。
 */
export class FloatingPublisher {
  constructor(
    private readonly getFloating: () => FloatingApi | undefined,
    private readonly listeners: Set<FloatingListener>,
  ) {}

  /** 进入/跟随某个块；enter 为真时优先走 onBlockEnter 以绕过浮窗关闭抑制 */
  push(ref: FloatingBlockRef, enter: boolean): void {
    const floating = this.getFloating();
    if (!floating) return;
    try {
      if (enter && floating.onBlockEnter) floating.onBlockEnter(ref);
      else floating.bindTo(ref);
    } catch {
      // 浮窗异常不得影响内联渲染
    }
  }

  notify(ref: FloatingBlockRef): void {
    for (const listener of this.listeners) {
      try {
        listener(ref);
      } catch {
        // 订阅方异常隔离
      }
    }
  }
}
