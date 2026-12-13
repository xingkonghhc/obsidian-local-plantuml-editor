/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-14
 * @responsibility 渲染浮窗五态（空/渲染中/未更新/就绪/错误）的状态指示与错误面板，使视图只负责布局与手势。
 */

import type { FloatingBlockRef } from '../types';
import { errorSummaryText, renderErrorSource } from '../view/error-highlight';
import { createElement } from './floating-dom';
import type { FloatingChromeRefs } from './floating-chrome';

/** 状态渲染所需节点；视图只提供引用，不参与分支判断 */
export interface FloatingStatusTargets {
  chrome: FloatingChromeRefs;
  hint: HTMLElement | null;
  error: HTMLElement | null;
}

/** 是否有可读的图：错误/空块即使携带旧 SVG 也不展示 */
export function hasFloatingImage(block: FloatingBlockRef): boolean {
  return Boolean(block.svg) && block.state !== 'error' && block.state !== 'empty';
}

/**
 * 刷新工具栏可用性、进度条、角标、居中提示与错误面板。
 * 进度/角标只改 hidden，不参与布局，因此不会推动图片或改变窗口尺寸。
 */
export function renderFloatingStatus(
  doc: Document,
  block: FloatingBlockRef,
  targets: FloatingStatusTargets,
): void {
  const { chrome, hint, error } = targets;
  const busy = block.state === 'rendering' || block.state === 'stale';
  const hasImage = hasFloatingImage(block);
  const ready = block.state === 'ready';

  // 有图才有工具：rendering 携带旧图时仍可读图，但复制/查看器只认 ready 的新图
  chrome.toolbar.hidden = !hasImage;
  chrome.progress.hidden = !busy;
  chrome.badge.hidden = !busy || !hasImage;
  chrome.badge.textContent = busy ? '渲染中…' : '';
  chrome.buttons.copy.disabled = !ready || !hasImage;
  chrome.buttons.viewer.disabled = !ready || !hasImage;

  if (hint) {
    // 有旧图时只显示角标、不遮图；无图时才用居中提示
    const text = busy && !hasImage ? '渲染中…' : block.state === 'empty' ? '此代码块为空' : '';
    hint.textContent = text;
    hint.hidden = text === '';
  }
  renderError(doc, block, error);
}

/** 错误态整块展示：语法错误且有源码时省略标题，直接源码面板、原因；无源码才回退诊断摘要 */
function renderError(doc: Document, block: FloatingBlockRef, errorEl: HTMLElement | null): void {
  if (!errorEl) return;
  const error = block.state === 'error' ? block.error : undefined;
  if (!error) {
    errorEl.hidden = true;
    return;
  }
  const title = createElement(doc, 'div', 'plantuml-error-title');
  const message = createElement(doc, 'div', 'plantuml-error-message');
  title.textContent = error.title;
  message.textContent = error.message;
  // 语法错误且有源码时不再重复标题：源码面板与原因已足够定位
  const children: HTMLElement[] = error.kind === 'syntax' && block.source?.trim() ? [] : [title];
  if (block.source?.trim()) {
    const source = createElement(doc, 'pre', 'plantuml-error-source');
    renderErrorSource(doc, source, block.source, error);
    children.push(source);
  } else {
    const detail = createElement(doc, 'div', 'plantuml-error-detail');
    detail.textContent = errorSummaryText(error);
    detail.hidden = detail.textContent === '';
    children.push(detail);
  }
  children.push(message);
  errorEl.replaceChildren(...children);
  errorEl.hidden = false;
}
