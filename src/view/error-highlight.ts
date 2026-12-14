/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 用 CodeMirror 6 行装饰高亮 Live Preview 中的 PlantUML 出错行，并提供内联/浮窗共用的错误源码面板渲染。
 */

import type { Editor } from 'obsidian';
import { StateEffect, StateField, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import type { RenderError } from '../types';

/** 行高亮的 CSS 类名；样式见 styles.css 的 .plantuml-error-line */
export const ERROR_LINE_CLASS = 'plantuml-error-line';

/**
 * 把错误源码按行写入容器：每行一个 span，命中 error.line（1 基）的行加错误类名。
 * 全部使用 textContent，天然转义，不解析源码中的 HTML。
 */
export function renderErrorSource(
  doc: Document,
  container: HTMLElement,
  source: string,
  error: RenderError,
): void {
  container.replaceChildren();
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const target = typeof error.line === 'number' ? error.line : -1;
  lines.forEach((text, index) => {
    // 允许的 doc 例外：错误源码行必须归属调用方传入的编辑器文档，不能用全局 createSpan。
    const lineEl = doc.createElement('span');
    lineEl.textContent = text;
    if (index + 1 === target) lineEl.className = ERROR_LINE_CLASS;
    container.appendChild(lineEl);
    if (index < lines.length - 1) container.appendChild(doc.createTextNode('\n'));
  });
}

/** 错误摘要：行号（若有）与诊断详情各占一行，供内联/浮窗共用 */
export function errorSummaryText(error: RenderError): string {
  const parts: string[] = [];
  if (typeof error.line === 'number' && error.line > 0) parts.push(`第 ${error.line} 行`);
  if (error.detail) parts.push(error.detail);
  return parts.join('\n');
}

/** 设置/清除高亮行（1 基行号；null 表示清除） */
const setErrorLine = StateEffect.define<number | null>();

/** 单行装饰：整行背景标红，不改变文本内容 */
const errorLineDecoration = Decoration.line({ class: ERROR_LINE_CLASS });

/** 保存当前高亮行集合；文档变化时由 CM6 自动映射位置 */
const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setErrorLine)) continue;
      next = effect.value === null ? Decoration.none : buildDecorations(transaction.state.doc, effect.value);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** 行高亮扩展；首次使用时通过 StateEffect.appendConfig 注入到目标 EditorView */
export const errorHighlightExtension: Extension = errorLineField;

/** 已注入扩展的视图；重复 dispatch appendConfig 会产生重复 StateField */
const injectedViews = new WeakSet<EditorView>();

/** 已派发的错误行；同一行重复 show 不再 dispatch，减少编辑器事务 */
const appliedLines = new WeakMap<EditorView, number>();

/** 需要高亮的活动块快照（只取最小字段，避免与状态机耦合） */
export interface ErrorHighlightTarget {
  ownerKey: string;
  source: string;
  /** 围栏起始行（0 基） */
  lineStart: number;
  phase: 'idle' | 'rendering' | 'stale' | 'error';
  error: RenderError | null;
}

/** 从 Obsidian 编辑器上取 CM6 视图；取不到时返回 null（阅读视图/非 Live Preview） */
function getEditorView(editor: Editor | null | undefined): EditorView | null {
  if (!editor) return null;
  const view = (editor as unknown as { cm?: EditorView }).cm;
  return view && typeof view.dispatch === 'function' ? view : null;
}

/** 构造指定行的装饰；行号越界或文档异常时返回空装饰 */
function buildDecorations(doc: Text, line: number): DecorationSet {
  if (!Number.isInteger(line) || line < 1 || line > doc.lines) return Decoration.none;
  try {
    return Decoration.set([errorLineDecoration.range(doc.line(line).from)]);
  } catch {
    return Decoration.none;
  }
}

/** 向编辑器派发高亮；扩展未注入时先 appendConfig，失败静默降级 */
function applyLine(editor: Editor, line: number): boolean {
  const view = getEditorView(editor);
  if (!view) return false;
  try {
    if (!injectedViews.has(view)) {
      view.dispatch({ effects: StateEffect.appendConfig.of(errorHighlightExtension) });
      injectedViews.add(view);
    }
    // 行号未变：装饰已由 CodeMirror 随文档变化映射，无需再派发事务
    if (appliedLines.get(view) === line) return true;
    view.dispatch({ effects: setErrorLine.of(line) });
    appliedLines.set(view, line);
    return true;
  } catch {
    return false;
  }
}

/** 清除编辑器上的错误行高亮；未注入或视图已销毁时静默跳过 */
export function clearErrorLine(editor: Editor | null | undefined): void {
  const view = getEditorView(editor);
  if (!view || !injectedViews.has(view)) return;
  if (!appliedLines.has(view)) return;
  appliedLines.delete(view);
  try {
    view.dispatch({ effects: setErrorLine.of(null) });
  } catch {
    // 编辑器已卸载：忽略
  }
}

/** 两个源码行在忽略空白差异后是否相同（detail 已经过脱敏折叠） */
function sameLine(left: string, right: string): boolean {
  return left.replace(/\s+/g, ' ').trim() === right.replace(/\s+/g, ' ').trim();
}

/** 在块内查找与 detail 文本最接近的行（0 基）；优先取靠近算术预期的那一处 */
function findDetailLine(lines: readonly string[], detail: string, expected: number): number {
  let found = -1;
  let distance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < lines.length; index += 1) {
    if (!sameLine(lines[index], detail)) continue;
    const current = expected >= 0 ? Math.abs(index - expected) : 0;
    if (current < distance) {
      found = index;
      distance = current;
    }
  }
  return found;
}

/**
 * 把渲染错误的相对行号映射为文件行号（1 基）。
 * 区分自带 `@startuml` 与自动包裹：自动包裹时第 1 行是合成的 @startuml；
 * detail 文本能在块内匹配时优先采用，解决前导空行与重复行的偏移。
 */
export function resolveErrorFileLine(
  source: string,
  lineStart: number,
  relativeLine: number,
  detail?: string,
): number | null {
  if (!Number.isFinite(relativeLine) || relativeLine < 1) return null;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const firstContent = lines.findIndex((line) => line.trim() !== '');
  if (firstContent < 0) return null;

  const startuml = lines.findIndex((line) => /^\s*@startuml\b/i.test(line));
  const anchor = startuml >= 0 ? startuml : firstContent;
  // 自动包裹时相对第 1 行是合成 @startuml，真实源码从第 2 行开始
  const expected = startuml >= 0 ? anchor + relativeLine - 1 : anchor + relativeLine - 2;
  const fallback = expected >= 0 && expected < lines.length ? expected : -1;
  const matched = detail ? findDetailLine(lines, detail, fallback) : -1;
  const index = matched >= 0 ? matched : fallback;
  if (index < 0) return null;
  // 围栏行（lineStart）之后的第一行是块内容第 0 行；对外返回 1 基文件行号
  return Math.max(0, lineStart) + index + 2;
}

/**
 * 活动块错误行高亮器：持有上一次高亮的编辑器与块，负责切换/成功时清理。
 * 所有异常都被吞掉，编辑器不可用时完全不影响渲染主流程。
 */
export class ErrorLineHighlighter {
  private last: { editor: Editor; ownerKey: string } | null = null;

  /**
   * 同步一次高亮：非错误态、无行号或无法映射时清除。
   * 组合期间 isBlocked 为真时只保留旧状态、不派发事务；flush 后由编辑器同步重算。
   */
  show(
    editor: Editor | null | undefined,
    target: ErrorHighlightTarget,
    isBlocked?: () => boolean,
  ): void {
    if (isBlocked?.()) return;
    const relative = target.error?.line;
    if (!editor || target.phase !== 'error' || typeof relative !== 'number') {
      this.clear();
      return;
    }
    const line = resolveErrorFileLine(target.source, target.lineStart, relative, target.error?.detail);
    if (line === null) {
      this.clear();
      return;
    }
    if (this.last && (this.last.editor !== editor || this.last.ownerKey !== target.ownerKey)) {
      this.clear();
    }
    if (!applyLine(editor, line)) return;
    this.last = { editor, ownerKey: target.ownerKey };
  }

  /** 清除当前高亮；切换块、渲染成功、光标离开与卸载时调用 */
  clear(isBlocked?: () => boolean): void {
    if (isBlocked?.()) return;
    const last = this.last;
    if (!last) return;
    this.last = null;
    clearErrorLine(last.editor);
  }
}
