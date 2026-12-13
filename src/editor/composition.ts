/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 跟踪编辑器组合输入状态，提供全局组合门禁、失焦收尾、watchdog 与卸载恢复。
 */

import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Editor } from 'obsidian';
import { debug } from '../diagnostics/logger';
import type { EditorFeature } from './registry';

// 组合态只由 DOM composition 事件维护，不向编辑器 dispatch 任何事务。

/** 组合结束后的 Enter 宽限期；渲染侧共用同一常量 */
export const IME_GRACE_MS = 150;
/** 组合态 watchdog：长时间没有任何活动时强制收尾，避免门卡死 */
export const IME_WATCHDOG_MS = 10_000;

/** 组合结束原因；写入 ime:end 日志 */
export type CompositionEndReason = 'event' | 'blur' | 'watchdog' | 'dispose';

/** 正在组合的编辑器视图集合；WeakSet 避免持有已卸载视图 */
let composingViews = new WeakSet<EditorView>();
/** 与 WeakSet 同步的强引用集合，仅用于 watchdog 与 dispose 遍历 */
const activeViews = new Set<EditorView>();
/** 每个视图的组合开始时间，用于 ime:end 的 durationMs */
const startedAt = new Map<EditorView, number>();
/** 每个视图的 watchdog 定时器 */
const watchdogs = new Map<EditorView, ReturnType<typeof setTimeout>>();
/** 组合中的视图数量；WeakSet 无法读取 size，单独计数供全局门禁使用 */
let composingCount = 0;

/** 组合态监听器；参数为视图与是否进入组合 */
export type CompositionListener = (view: EditorView, composing: boolean) => void;

const listeners = new Set<CompositionListener>();

/** 广播组合状态；单个监听器异常不得影响其他订阅者 */
function emit(view: EditorView, composing: boolean): void {
  for (const listener of [...listeners]) {
    try {
      listener(view, composing);
    } catch {
      // 监听器自身异常与组合状态无关，忽略后继续通知
    }
  }
}

/** 清理指定视图的 watchdog 定时器 */
function clearWatchdog(view: EditorView): void {
  const timer = watchdogs.get(view);
  if (timer === undefined) return;
  clearTimeout(timer);
  watchdogs.delete(view);
}

/** 重新计时；compositionupdate 与 start 都会刷新 */
function armWatchdog(view: EditorView): void {
  clearWatchdog(view);
  const timer = setTimeout(() => {
    watchdogs.delete(view);
    // 只有仍然处于组合态时才需要强制收尾；已自然结束时 no-op。
    if (!isViewComposing(view)) return;
    noteEnd(view, 'watchdog');
  }, IME_WATCHDOG_MS) as ReturnType<typeof setTimeout> & { unref?: () => void };
  // Node 环境下的定时器不应阻止进程退出；浏览器环境没有 unref，可选调用。
  timer.unref?.();
  watchdogs.set(view, timer);
}

/** 标记视图进入组合；重复事件不会重复计数 */
function noteStart(view: EditorView): void {
  if (composingViews.has(view)) {
    armWatchdog(view);
    return;
  }
  composingViews.add(view);
  activeViews.add(view);
  startedAt.set(view, Date.now());
  composingCount += 1;
  armWatchdog(view);
  debug('ime:start', {
    reason: 'event',
    docLines: view.state.doc.lines,
    composing: composingCount,
  });
  emit(view, true);
}

/** 标记视图结束组合；未处于组合时 no-op */
function noteEnd(view: EditorView, reason: CompositionEndReason): void {
  clearWatchdog(view);
  if (!composingViews.delete(view)) return;
  activeViews.delete(view);
  composingCount = Math.max(0, composingCount - 1);
  const started = startedAt.get(view) ?? Date.now();
  startedAt.delete(view);
  debug('ime:end', {
    reason,
    durationMs: Date.now() - started,
    composing: composingCount,
  });
  emit(view, false);
}

/** 指定视图是否处于组合输入中；null/undefined 返回 false */
export function isViewComposing(view: EditorView | null | undefined): boolean {
  if (!view) return false;
  if (composingViews.has(view)) return true;
  // 回退读取 CodeMirror 自身的标志，覆盖 compositionstart 尚未观察到的窗口。
  const live = view as EditorView & { composing?: boolean; compositionStarted?: boolean };
  return live.composing === true || live.compositionStarted === true;
}

/** Obsidian 编辑器是否处于组合输入中；通过 editor.cm 读取 CodeMirror 视图 */
export function isEditorComposing(editor: Editor | null | undefined): boolean {
  if (!editor) return false;
  const view = (editor as Editor & { cm?: EditorView }).cm;
  return isViewComposing(view);
}

/** 是否有任一被跟踪视图处于组合输入中 */
export function isAnyComposing(): boolean {
  return composingCount > 0;
}

/** 订阅组合状态变化；返回取消订阅函数 */
export function onCompositionChange(listener: CompositionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 释放组合跟踪状态：清除全部 watchdog、移除监听并通知订阅者恢复。
 * 插件卸载时调用，保证下一次加载不会被上一会话的组合态卡住。
 */
export function disposeComposition(): void {
  for (const view of [...activeViews]) {
    clearWatchdog(view);
    composingViews.delete(view);
    startedAt.delete(view);
    debug('ime:end', { reason: 'dispose', durationMs: 0, composing: Math.max(0, composingCount - 1) });
    composingCount = Math.max(0, composingCount - 1);
    emit(view, false);
  }
  activeViews.clear();
  startedAt.clear();
  for (const timer of watchdogs.values()) clearTimeout(timer);
  watchdogs.clear();
  composingViews = new WeakSet<EditorView>();
  composingCount = 0;
  listeners.clear();
}

/** DOM composition 事件扩展；始终挂载，不随设置开关变化 */
export const compositionExtension: Extension = [
  EditorView.domEventHandlers({
    compositionstart: (_event, view) => {
      noteStart(view);
      return false;
    },
    compositionupdate: (_event, view) => {
      // 组合仍在进行：只刷新 watchdog，不改变门禁状态。
      if (composingViews.has(view)) armWatchdog(view);
      return false;
    },
    compositionend: (_event, view) => {
      noteEnd(view, 'event');
      return false;
    },
    blur: (_event, view) => {
      // 失焦时浏览器可能不再发送 compositionend，主动收尾避免组合态泄漏。
      noteEnd(view, 'blur');
      return false;
    },
  }),
  EditorView.updateListener.of((update) => {
    // 组合期间只要有文档变化也视为活动，避免 watchdog 误杀长组合。
    if (update.docChanged && composingViews.has(update.view)) armWatchdog(update.view);
  }),
];

/** 组合输入跟踪 feature：没有设置开关，始终启用 */
export const compositionFeature: EditorFeature = {
  id: 'composition',
  isEnabled: () => true,
  createExtension: () => compositionExtension,
};
