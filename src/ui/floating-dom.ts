/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供浮窗专用的轻量 DOM 工具：带内联样式的元素创建、按钮、SVG URL 与尺寸解析。
 */

import type { Size } from './zoom';

/** 创建带类名与内联样式的元素；浮窗视觉以内联样式为主，避免改动全局样式表 */
export function createElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  css = '',
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  node.style.cssText = css;
  return node;
}

/** 按钮统一阻止 mousedown 默认行为，避免点击控制条时把焦点从编辑器抢走 */
export function createButton(doc: Document, label: string, ariaLabel?: string): HTMLButtonElement {
  const node = createElement(doc, 'button', '');
  node.type = 'button';
  node.textContent = label;
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  node.addEventListener('mousedown', (event) => event.preventDefault());
  return node;
}

/** 指针目标是否落在交互控件内：拖动头部/平移时不得劫持按钮点击 */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  return !!node?.closest?.('button, a, input, textarea, select, [contenteditable="true"]');
}

/** 尺寸是否为有限正数 */
export function isPositiveSize(size: Size): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

/** Blob URL 是主路径；缺少 createObjectURL 的环境（如 jsdom）退化为 data URI */
export function createSvgUrl(svg: string): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob === 'function') {
    try {
      return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    } catch {
      // 继续走 data URI 兜底
    }
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 只回收本模块创建的 Blob URL，data URI 无需释放 */
export function releaseSvgUrl(url: string): void {
  if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

/** img 未给出 naturalWidth 时（个别 jar 只输出 viewBox）从 SVG 标签解析尺寸 */
export function readSvgSize(svg: string): Size | null {
  const tag = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!tag) return null;
  const box = /\sviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  const parts = (box?.[1] ?? box?.[2] ?? '').split(/[\s,]+/).map((part) => Number.parseFloat(part));
  if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
    return { width: parts[2], height: parts[3] };
  }
  // 属性名前必须是空白，避免把 stroke-width 之类误当成 width
  const read = (name: string): number => {
    const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return Number.parseFloat(match?.[1] ?? match?.[2] ?? '');
  };
  const size: Size = { width: read('width'), height: read('height') };
  return isPositiveSize(size) ? size : null;
}
