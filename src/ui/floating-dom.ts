/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供浮窗专用的轻量 DOM 工具：元素/图标按钮创建、几何变量写入、SVG URL 与尺寸解析。
 */

import type { Size } from './zoom';

/** 创建带类名的元素；颜色/边框/悬停等视觉统一由 styles.css 提供 */
export function createElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  return node;
}

/** 浮窗几何；字段缺省表示本次不写入，便于位置/尺寸分两次更新 */
export interface FloatingGeometry {
  /** 左上角 x（px） */
  x?: number;
  /** 左上角 y（px） */
  y?: number;
  /** 宽度（px） */
  w?: number;
  /** 高度（px） */
  h?: number;
}

/**
 * 浮窗几何的唯一写入入口：只写 CSS 变量，left/top/width/height 表达式固定在 styles.css。
 * 调用方不得直接拼接定位字符串或给元素写内联样式。
 */
export function applyFloatingGeometry(el: HTMLElement, geometry: FloatingGeometry): void {
  const props: Record<string, string> = {};
  if (geometry.x !== undefined) props['--plantuml-float-x'] = `${geometry.x}px`;
  if (geometry.y !== undefined) props['--plantuml-float-y'] = `${geometry.y}px`;
  if (geometry.w !== undefined) props['--plantuml-float-w'] = `${geometry.w}px`;
  if (geometry.h !== undefined) props['--plantuml-float-h'] = `${geometry.h}px`;
  if (Object.keys(props).length === 0) return;
  el.setCssProps(props);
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

/** 浮窗图标名；图标以内联 SVG 描边实现，颜色随 currentColor 继承主题，不依赖图标注册表 */
export type FloatingIconName = 'close' | 'fit' | 'reset' | 'copy' | 'viewer';

/** 24×24 视口下的图标路径；仅描边、无填充，交给 CSS 的 color 着色 */
const ICON_PATHS: Record<FloatingIconName, readonly string[]> = {
  close: ['M18 6 6 18', 'M6 6l12 12'],
  fit: [
    'M3 7V5a2 2 0 0 1 2-2h2',
    'M17 3h2a2 2 0 0 1 2 2v2',
    'M21 17v2a2 2 0 0 1-2 2h-2',
    'M7 21H5a2 2 0 0 1-2-2v-2',
  ],
  reset: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'],
  copy: [
    'M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z',
    'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  ],
  viewer: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
};

/**
 * 创建图标按钮：中文 aria-label + title 兜底提示，mousedown 阻止焦点转移。
 * 图标内容为 aria-hidden，按钮语义完全由 aria-label 承担。
 */
export function createIconButton(doc: Document, icon: FloatingIconName, label: string): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.addEventListener('mousedown', (event) => event.preventDefault());
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of ICON_PATHS[icon]) {
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  button.appendChild(svg);
  return button;
}
