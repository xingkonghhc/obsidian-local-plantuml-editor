/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现单实例覆盖式图片查看器：拖拽平移、Ctrl/Cmd 滚轮缩放、控制条与关闭后焦点/滚动恢复。
 */

import { Modal, type App } from 'obsidian';
import type { ModuleRegister } from '../types';
import {
  ZoomModel,
  attachZoomGesture,
  createInitialState,
  formatPercent,
  type Size,
  type ZoomState,
} from './zoom';

/** 打开查看器的可选参数；view 与浮窗只需提供标题与归属键 */
export interface ViewerOptions {
  /** 未经过 registerViewer 注册时可直接传入 App（测试/多窗口场景） */
  app?: App;
  /** 例：'diagram.puml · 块 2' */
  title?: string;
  ownerKey?: string;
}

const VIEWER_CLASS = 'plantuml-viewer';
const TOOLBAR_CLASS = 'plantuml-viewer-toolbar';
const CANVAS_CLASS = 'plantuml-viewer-canvas';
const PERCENT_CLASS = 'plantuml-zoom-percent';

/** 关闭时用于恢复滚动的已知滚动容器（Obsidian 编辑器/阅读视图） */
const SCROLLER_SELECTOR = '.cm-scroller, .markdown-preview-view, .markdown-reading-view, .workspace-leaf-content';

const DEFAULT_TITLE = 'PlantUML 预览';

interface ScrollSnapshot {
  el: HTMLElement;
  top: number;
  left: number;
}

interface ViewSnapshot {
  focus: HTMLElement | null;
  windowX: number;
  windowY: number;
  scrollers: ScrollSnapshot[];
}

/** 当前打开的查看器（全局单实例） */
let activeModal: PlantumlViewerModal | null = null;
/** registerViewer 注入的 App；view/浮窗未显式传 app 时使用 */
let registeredApp: App | null = null;

// ---------------------------------------------------------------------------
// 查看器
// ---------------------------------------------------------------------------

class PlantumlViewerModal extends Modal {
  private readonly model = new ZoomModel();
  private readonly notifyClosed: () => void;
  private svgSource: string;
  private titleText: string;
  private ownerKey: string;

  private headingEl: HTMLElement | null = null;
  private percentEl: HTMLElement | null = null;
  private canvasEl: HTMLElement | null = null;
  private imageEl: HTMLImageElement | null = null;
  private imageUrl: string | null = null;
  private cleanupGesture: (() => void) | null = null;
  private zoomControls: HTMLButtonElement[] = [];
  private contentSize: Size | null = null;
  private loaded = false;
  private didClose = false;

  constructor(app: App, svg: string, options: ViewerOptions, onClosed: () => void) {
    super(app);
    this.svgSource = svg;
    this.titleText = options.title ?? '';
    this.ownerKey = options.ownerKey ?? '';
    this.notifyClosed = onClosed;
  }

  override onOpen(): void {
    this.buildDom();
    this.loadDiagram();
  }

  override onClose(): void {
    this.cleanupGesture?.();
    this.cleanupGesture = null;
    this.disposeImage();
    if (this.didClose) return;
    this.didClose = true;
    this.notifyClosed();
  }

  /** 已打开时原地替换内容（单实例语义，不叠加模态） */
  replace(svg: string, options: ViewerOptions): void {
    this.svgSource = svg;
    if (options.title !== undefined) this.titleText = options.title;
    if (options.ownerKey !== undefined) this.ownerKey = options.ownerKey;
    this.updateHeading();
    this.loadDiagram();
  }

  private buildDom(): void {
    const { modalEl, contentEl } = this;
    modalEl.classList.add(VIEWER_CLASS);
    modalEl.dataset.ownerKey = this.ownerKey;
    modalEl.setAttribute('aria-label', 'PlantUML 图片查看器');
    // 让 Modal 铺满窗口；具体视觉由 styles.css 的统一类名接管
    modalEl.style.padding = '0';
    modalEl.style.width = '100%';
    modalEl.style.height = '100%';
    modalEl.style.maxWidth = 'none';
    modalEl.style.borderRadius = '0';

    contentEl.replaceChildren();
    contentEl.style.display = 'flex';
    contentEl.style.flexDirection = 'column';
    contentEl.style.height = '100%';
    contentEl.style.padding = '0';
    contentEl.style.overflow = 'hidden';

    const toolbar = document.createElement('div');
    toolbar.className = TOOLBAR_CLASS;
    toolbar.style.flex = '0 0 auto';
    toolbar.style.padding = '8px 12px';

    const heading = document.createElement('span');
    heading.textContent = this.displayTitle();
    heading.style.flex = '1 1 auto';
    heading.style.overflow = 'hidden';
    heading.style.textOverflow = 'ellipsis';
    heading.style.whiteSpace = 'nowrap';
    this.headingEl = heading;

    this.percentEl = document.createElement('span');
    this.percentEl.className = PERCENT_CLASS;
    this.percentEl.textContent = formatPercent(createInitialState().scale);

    this.zoomControls = [
      createButton('适应窗口', () => this.handleFit()),
      createButton('1:1', () => this.handleActualSize()),
      createButton('重置', () => this.handleReset()),
    ];
    const closeButton = createButton('关闭', () => this.close());

    toolbar.append(heading, ...this.zoomControls, this.percentEl, closeButton);

    const canvas = document.createElement('div');
    canvas.className = CANVAS_CLASS;
    canvas.style.flex = '1 1 auto';
    canvas.style.position = 'relative';
    canvas.style.minHeight = '0';
    canvas.style.cursor = 'grab';
    canvas.style.touchAction = 'none';
    canvas.style.userSelect = 'none';
    this.canvasEl = canvas;

    contentEl.append(toolbar, canvas);

    // 缩放/平移手势只绑定在画布上，控制条按钮不参与拖拽
    this.cleanupGesture = attachZoomGesture(canvas, {
      getState: () => this.model.state,
      onChange: (next: ZoomState) => this.applyState(this.model.setState(next)),
    });

    this.setZoomControlsEnabled(false);
  }

  /** 载入（或替换）SVG；旧 Blob URL 立即回收 */
  private loadDiagram(): void {
    const canvas = this.canvasEl;
    if (!canvas) return;

    this.disposeImage();
    this.loaded = false;
    this.contentSize = null;
    this.setZoomControlsEnabled(false);
    this.model.setState(createInitialState());
    this.applyState(createInitialState());

    const image = document.createElement('img');
    image.draggable = false;
    image.alt = this.displayTitle();
    image.style.position = 'absolute';
    image.style.top = '0';
    image.style.left = '0';
    image.style.maxWidth = 'none';
    image.style.maxHeight = 'none';
    image.style.transformOrigin = '0 0';
    image.style.willChange = 'transform';
    image.style.pointerEvents = 'none';
    image.style.userSelect = 'none';
    image.onload = () => this.handleImageLoad();
    this.imageEl = image;

    this.imageUrl = createSvgUrl(this.svgSource);
    image.src = this.imageUrl;
    canvas.appendChild(image);
  }

  private handleImageLoad(): void {
    const image = this.imageEl;
    if (!image) return;

    const natural: Size = { width: image.naturalWidth, height: image.naturalHeight };
    const size = isPositiveSize(natural) ? natural : readSvgSize(this.svgSource) ?? { width: 1, height: 1 };
    this.contentSize = size;
    this.loaded = true;
    this.setZoomControlsEnabled(true);
    this.applyState(this.model.fit(this.measureViewport(), size));
  }

  private handleFit(): void {
    if (!this.contentSize) return;
    this.applyState(this.model.fit(this.measureViewport(), this.contentSize));
  }

  private handleActualSize(): void {
    if (!this.loaded) return;
    this.applyState(this.model.actualSize());
  }

  private handleReset(): void {
    if (!this.loaded) return;
    this.applyState(this.model.reset());
  }

  /** 缩放与平移只改 transform，避免布局抖动 */
  private applyState(state: ZoomState): void {
    if (this.imageEl) {
      this.imageEl.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
    }
    if (this.percentEl) this.percentEl.textContent = formatPercent(state.scale);
  }

  private measureViewport(): Size {
    const width = this.canvasEl?.clientWidth ?? 0;
    const height = this.canvasEl?.clientHeight ?? 0;
    const fallbackWidth = typeof window === 'undefined' ? 0 : window.innerWidth;
    const fallbackHeight = typeof window === 'undefined' ? 0 : window.innerHeight;
    return {
      width: Math.max(1, width || fallbackWidth || 1),
      height: Math.max(1, height || fallbackHeight || 1),
    };
  }

  private setZoomControlsEnabled(enabled: boolean): void {
    for (const control of this.zoomControls) control.disabled = !enabled;
  }

  private updateHeading(): void {
    if (this.headingEl) this.headingEl.textContent = this.displayTitle();
    this.modalEl.dataset.ownerKey = this.ownerKey;
  }

  private displayTitle(): string {
    return this.titleText.trim() || DEFAULT_TITLE;
  }

  private disposeImage(): void {
    if (this.imageEl) {
      this.imageEl.onload = null;
      this.imageEl.remove();
      this.imageEl = null;
    }
    if (this.imageUrl) {
      releaseSvgUrl(this.imageUrl);
      this.imageUrl = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 对外门面
// ---------------------------------------------------------------------------

/** 打开（或替换）查看器；svg 为空时静默忽略，保证调用方无需 try/catch */
export function openViewer(svg: string, options: ViewerOptions = {}): void {
  if (!svg || !svg.trim()) return;
  if (activeModal) {
    activeModal.replace(svg, options);
    return;
  }

  const app = options.app ?? registeredApp;
  if (!app) return; // 尚未注册且未显式传 App：没有宿主可挂载 Modal

  const snapshot = captureViewSnapshot();
  const modal = new PlantumlViewerModal(app, svg, options, () => {
    if (activeModal === modal) activeModal = null;
    restoreViewSnapshot(snapshot);
    // 等 Modal 自身收尾后再补一次焦点恢复，避免被 Obsidian 的关闭流程覆盖
    void Promise.resolve().then(() => {
      if (!activeModal) restoreFocus(snapshot.focus);
    });
  });
  activeModal = modal;
  modal.open();
}

/** 关闭当前查看器（未打开时无副作用） */
export function closeViewer(): void {
  activeModal?.close();
}

/** 插件卸载：关闭查看器并清空 App 引用 */
export function destroyViewer(): void {
  registeredApp = null;
  const modal = activeModal;
  activeModal = null;
  modal?.close();
}

/** 注册查看器；只保存 App 引用与卸载清理，不创建任何 DOM */
export const registerViewer: ModuleRegister = (plugin) => {
  registeredApp = plugin.app;
  plugin.register(() => destroyViewer());
};

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

function createButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    onClick();
  });
  return button;
}

/** Blob URL 是主路径；缺少 createObjectURL 的环境（如 jsdom）退化为 data URI */
function createSvgUrl(svg: string): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob === 'function') {
    try {
      return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    } catch {
      // 继续走 data URI 兜底
    }
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function releaseSvgUrl(url: string): void {
  if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

/** 从 SVG 标签解析尺寸；优先 viewBox，兼容只有 viewBox 的 jar 输出 */
function readSvgSize(svg: string): Size | null {
  const tagMatch = svg.match(/<svg\b[^>]*>/i);
  if (!tagMatch) return null;
  const tag = tagMatch[0];

  const viewBox = readAttribute(tag, 'viewBox');
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map((part) => Number.parseFloat(part));
    if (parts.length === 4 && isPositiveSize({ width: parts[2], height: parts[3] })) {
      return { width: parts[2], height: parts[3] };
    }
  }

  const width = Number.parseFloat(readAttribute(tag, 'width') ?? '');
  const height = Number.parseFloat(readAttribute(tag, 'height') ?? '');
  const size: Size = { width, height };
  return isPositiveSize(size) ? size : null;
}

function readAttribute(tag: string, name: string): string | null {
  // 限定属性名前必须是空白，避免把 stroke-width 之类误当成 width
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = tag.match(pattern);
  if (!match) return null;
  return match[1] ?? match[2] ?? null;
}

function isPositiveSize(size: Size): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

// ---------------------------------------------------------------------------
// 打开前的焦点与滚动快照
// ---------------------------------------------------------------------------

function captureViewSnapshot(): ViewSnapshot {
  const active = typeof document === 'undefined' ? null : document.activeElement;
  const scrollers: ScrollSnapshot[] = [];
  if (typeof document !== 'undefined') {
    document.querySelectorAll<HTMLElement>(SCROLLER_SELECTOR).forEach((el) => {
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        scrollers.push({ el, top: el.scrollTop, left: el.scrollLeft });
      }
    });
  }
  return {
    focus: active instanceof HTMLElement ? active : null,
    windowX: typeof window === 'undefined' ? 0 : window.scrollX || 0,
    windowY: typeof window === 'undefined' ? 0 : window.scrollY || 0,
    scrollers,
  };
}

function restoreViewSnapshot(snapshot: ViewSnapshot): void {
  for (const { el, top, left } of snapshot.scrollers) {
    if (!el.isConnected) continue;
    el.scrollTop = top;
    el.scrollLeft = left;
  }
  if (typeof window !== 'undefined') {
    try {
      window.scrollTo(snapshot.windowX, snapshot.windowY);
    } catch {
      // 某些嵌入环境不支持 scrollTo，忽略即可
    }
  }
  restoreFocus(snapshot.focus);
}

function restoreFocus(el: HTMLElement | null): void {
  if (!el || !el.isConnected) return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
}
