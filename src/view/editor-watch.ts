/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 为编辑器挂载只读旁路监听（点击/聚焦），在 editor-change 未触发时也能立即重算 activeBlock。
 */

import type { Editor, Plugin } from 'obsidian';
import type { TimerApi } from './debounce';

/** 点击这些区域不触发同步：真正进入源码编辑由 focusin 兜底 */
const RENDERED_CLICK_SELECTOR = '.cm-embed-block, .edit-block-button, .markdown-preview-view';

/** 读取指定文件当前光标行；活动编辑器或文件不匹配时返回 null */
export function cursorLineFor(plugin: Plugin, sourcePath: string): number | null {
  const info = plugin.app?.workspace?.activeEditor;
  const editor = info?.editor;
  if (!editor || info?.file?.path !== sourcePath) return null;
  return editor.getCursor().line;
}

/** 编辑器 → 当前文件路径；已挂监听的编辑器 → 卸载函数 */
export interface EditorWatchState {
  paths: WeakMap<Editor, string>;
  watchers: Map<Editor, () => void>;
}

/**
 * 记录编辑器路径并确保只挂一次旁路监听。
 * notify 由调用方提供，内部每次点击/聚焦都会重新读取最新路径。
 */
export function watchEditor(
  state: EditorWatchState,
  editor: Editor,
  path: string,
  notify: () => void,
): void {
  state.paths.set(editor, path);
  if (state.watchers.has(editor)) return;

  const cm = (editor as unknown as { cm?: { contentDOM?: HTMLElement; dom?: HTMLElement } }).cm;
  const target = cm?.contentDOM ?? cm?.dom;
  if (!target) return;

  const onMouseDown = (event: Event): void => {
    if ((event.target as HTMLElement | null)?.closest?.(RENDERED_CLICK_SELECTOR)) return;
    notify();
  };
  const onFocusIn = (): void => notify();
  target.addEventListener('mousedown', onMouseDown);
  target.addEventListener('focusin', onFocusIn);
  state.watchers.set(editor, () => {
    target.removeEventListener('mousedown', onMouseDown);
    target.removeEventListener('focusin', onFocusIn);
  });
}

/**
 * 编辑器变更节流器：把高频 editor-change 合并成一次同步。
 * 只持有最后一个待处理编辑器与定时器，卸载时清空，避免回调在销毁后写 DOM。
 */
export class EditorChangeThrottle {
  private timer: number | null = null;
  private pending: { editor: Editor; path: string } | null = null;

  constructor(
    private readonly timers: TimerApi,
    private readonly delayMs: number,
    private readonly run: (editor: Editor, path: string) => void,
  ) {}

  push(editor: Editor, path: string): void {
    this.pending = { editor, path };
    if (this.timer !== null) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      const pending = this.pending;
      this.pending = null;
      if (pending) this.run(pending.editor, pending.path);
    }, this.delayMs);
  }

  dispose(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
