/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现浮窗视图层：挂载 body 的 DOM、拖动与位置夹紧、可调尺寸、默认适应窗口、缩放控制与错误摘要。
 */

import type { FloatingBlockRef } from '../types';
import { attachDiagramMenu } from '../export/menu';
import { errorSummaryText, renderErrorSource } from '../view/error-highlight';
import {
  DEFAULT_FLOATING_HEIGHT, DEFAULT_FLOATING_WIDTH, clampFloatingPosition, defaultFloatingPosition,
  type FloatingPosition, type FloatingSize,
} from './floating-state';
import { attachFloatingResize } from './floating-resize';
import { attachFloatingDrag, type FloatingDragHandle } from './floating-drag';
import {
  createButton,
  createElement,
  createSvgUrl,
  isPositiveSize,
  readSvgSize,
  releaseSvgUrl,
} from './floating-dom';
import {
  ZoomModel, attachZoomGesture, createInitialState, formatPercent,
  type Size, type ZoomState,
} from './zoom';

/** 浮窗视图回调；视图不持有会话状态，只把用户动作回传控制器 */
export interface FloatingViewCallbacks {
  /** 点击关闭按钮 */
  onClose: () => void;
  /** 双击图片：交给查看器打开 */
  onOpenViewer: (block: FloatingBlockRef) => void;
  /** 位置被夹紧或拖动后的结果，供状态机记忆 */
  onPositionChange: (position: FloatingPosition) => void;
  /** 拖拽调整尺寸后的结果，供状态机在会话内记忆 */
  onSizeChange: (size: FloatingSize) => void;
}

/** show 的可选项：尺寸来自会话状态；resetFit 表示新的一次停留 */
export interface FloatingShowOptions {
  /** 会话内记忆的窗口尺寸；null 表示默认尺寸 */
  size?: FloatingSize | null;
  /** 重新进入/重新显示时重置为适应窗口 */
  resetFit?: boolean;
}

/**
 * 单实例浮窗视图：只展示 processor 推送的块快照与用户手势，显隐策略由 floating.ts 的状态机决定。
 */
export class FloatingView {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly callbacks: FloatingViewCallbacks;
  private readonly model = new ZoomModel();

  private root: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private toolbarEl: HTMLElement | null = null;
  private percentEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private imageEl: HTMLImageElement | null = null;
  private progressEl: HTMLElement | null = null;
  private badgeEl: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private errorEl: HTMLElement | null = null;
  private resizeEl: HTMLElement | null = null;
  private zoomButtons: HTMLButtonElement[] = [];

  private current: FloatingBlockRef | null = null;
  private boundOwnerKey: string | null = null;
  private svg: string | null = null;
  private imageUrl: string | null = null;
  private contentSize: Size | null = null;
  /** 本次停留内用户是否手动缩放/平移；手动后不再自动 fit，直到离开块或点「适应窗口」 */
  private manualZoom = false;
  private controlsReady = false;
  private drag: FloatingDragHandle | null = null;
  private lastPosition: FloatingPosition | null = null;
  private detachGesture: (() => void) | null = null;
  private detachMenu: (() => void) | null = null;
  private detachResize: (() => void) | null = null;

  private readonly onResize = (): void => {
    if (this.root?.isConnected) this.applyPosition(this.lastPosition);
  };

  constructor(doc: Document, win: Window, callbacks: FloatingViewCallbacks) {
    this.doc = doc;
    this.win = win;
    this.callbacks = callbacks;
  }

  /** 显示并渲染块内容；position 为 null 时使用默认右下角锚点 */
  show(block: FloatingBlockRef, position: FloatingPosition | null, options: FloatingShowOptions = {}): void {
    this.ensureDom();
    this.mount();
    if (options.size !== undefined) this.applySize(options.size);
    if (options.resetFit) this.beginStay();
    this.render(block);
    if (options.resetFit) this.tryFit();
    this.applyPosition(position);
  }

  /** 移出 DOM，保留位置、尺寸与已建好的节点，便于下次立即恢复 */
  hide(): void {
    this.drag?.cancel();
    this.root?.remove();
  }

  destroy(): void {
    this.drag?.detach();
    this.drag = null;
    this.detachGesture?.();
    this.detachMenu?.();
    this.detachResize?.();
    this.detachGesture = null;
    this.detachMenu = null;
    this.detachResize = null;
    this.win.removeEventListener('resize', this.onResize);
    this.releaseImage();
    this.root?.remove();
    this.root = null;
    this.bodyEl = null;
    this.imageEl = null;
    this.resizeEl = null;
    this.current = null;
    this.boundOwnerKey = null;
  }

  // ---- DOM -----------------------------------------------------------------

  private ensureDom(): void {
    if (this.root) return;
    const doc = this.doc;

    const root = createElement(doc, 'div', 'plantuml-floating',
      'display:flex;flex-direction:column;overflow:hidden;border-radius:8px;'
      + `width:${DEFAULT_FLOATING_WIDTH}px;`
      + 'background:var(--background-primary);box-shadow:0 8px 24px rgba(0,0,0,.25);');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'PlantUML 悬浮预览');
    // 不进入 Tab 序列，也从不调用 focus()：打开浮窗不得抢走编辑器焦点
    root.tabIndex = -1;
    this.root = root;

    const header = createElement(doc, 'div', 'plantuml-floating-header',
      'display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:8px 10px;'
      + 'background:var(--background-secondary);');
    this.titleEl = createElement(doc, 'span', 'plantuml-floating-title',
      'flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;');
    const closeButton = createButton(doc, '×', '关闭浮窗');
    closeButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.callbacks.onClose();
    });
    header.append(this.titleEl, closeButton);

    const toolbar = createElement(doc, 'div', 'plantuml-floating-toolbar',
      'padding:4px 8px;border-top:1px solid var(--background-modifier-border);');
    this.toolbarEl = toolbar;
    this.percentEl = createElement(doc, 'span', 'plantuml-zoom-percent', '');
    this.percentEl.textContent = formatPercent(createInitialState().scale);
    this.zoomButtons = [createButton(doc, '适应窗口'), createButton(doc, '1:1'), createButton(doc, '重置')];
    this.zoomButtons[0].addEventListener('click', (event) => { event.preventDefault(); this.handleFit(); });
    this.zoomButtons[1].addEventListener('click', (event) => { event.preventDefault(); this.handleActualSize(); });
    this.zoomButtons[2].addEventListener('click', (event) => { event.preventDefault(); this.handleReset(); });
    toolbar.append(...this.zoomButtons, this.percentEl);

    const body = createElement(doc, 'div', 'plantuml-floating-body',
      'position:relative;min-height:0;overflow:hidden;flex:1 1 auto;'
      + `height:${DEFAULT_FLOATING_HEIGHT}px;cursor:grab;touch-action:none;user-select:none;`);
    this.bodyEl = body;

    const image = createElement(doc, 'img', 'plantuml-floating-image',
      'position:absolute;top:0;left:0;max-width:none;max-height:none;'
      + 'transform-origin:0 0;will-change:transform;pointer-events:none;user-select:none;');
    image.draggable = false;
    image.hidden = true;
    image.onload = (): void => this.handleImageLoad();
    this.imageEl = image;

    this.progressEl = createElement(doc, 'div', 'plantuml-progress', '');
    this.progressEl.hidden = true;
    this.badgeEl = createElement(doc, 'span', 'plantuml-render-badge', '');
    this.badgeEl.hidden = true;
    this.hintEl = createElement(doc, 'div', 'plantuml-floating-hint',
      'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;'
      + 'color:var(--text-muted);pointer-events:none;');
    this.hintEl.hidden = true;
    this.errorEl = createElement(doc, 'div', 'plantuml-error',
      'position:absolute;inset:0;overflow:auto;user-select:text;'
      + 'background:var(--background-secondary);');
    this.errorEl.hidden = true;
    body.append(image, this.progressEl, this.badgeEl, this.hintEl, this.errorEl);

    const resize = createElement(doc, 'div', 'plantuml-floating-resize',
      'position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;z-index:2;');
    this.resizeEl = resize;
    root.append(header, toolbar, body, resize);

    // 缩放/平移与右键菜单都复用现成模块，浮窗不重复实现
    this.detachGesture = attachZoomGesture(body, {
      getState: () => this.model.state,
      onChange: (next: ZoomState) => {
        this.manualZoom = true;
        this.applyZoom(this.model.setState(next));
      },
      enablePan: true,
    });
    this.detachMenu = attachDiagramMenu(body, () => (this.current?.state === 'ready' ? this.svg : null));
    this.detachResize = attachFloatingResize(resize, root, {
      getViewport: () => this.viewport(),
      getSize: () => this.measureWindow(),
      onResize: (size) => this.handleResize(size),
    });
    body.addEventListener('dblclick', (event) => {
      event.preventDefault();
      // 双击只在就绪且带图时取图：渲染中虽展示旧图，但不把它交给查看器
      const block = this.current;
      if (block && block.state === 'ready' && block.svg) this.callbacks.onOpenViewer(block);
    });
    this.drag = attachFloatingDrag(header, root, {
      getPosition: () => this.lastPosition,
      getViewport: () => this.viewport(),
      getSize: () => this.measureWindow(),
      onMove: (position) => this.applyDrag(position),
    });
    this.win.addEventListener('resize', this.onResize);
    this.setControlsEnabled(false);
  }

  /** 隐藏时移出 DOM（而不是仅 display:none），确保不拦截任何键盘/指针事件 */
  private mount(): void {
    const root = this.root;
    if (!root) return;
    if (!root.isConnected) this.doc.body.appendChild(root);
    root.style.display = 'flex';
  }

  // ---- 内容渲染（只消费 processor 推送，不发起渲染） -------------------------

  /** 新的一次停留：清除手动缩放标记，让后续内容/尺寸变化重新 fit */
  private beginStay(): void {
    this.manualZoom = false;
  }

  private render(block: FloatingBlockRef): void {
    const root = this.root;
    if (!root || !this.titleEl) return;
    const changed = this.boundOwnerKey !== block.ownerKey;
    // 除错误/空块外都展示当前图：rendering/stale 保留上一版，避免闪空白
    const showImage = this.shouldShowImage(block);
    this.boundOwnerKey = block.ownerKey;
    this.current = block;
    if (changed) {
      // 切换绑定块：重置缩放并强制重新读取自然尺寸，保证新块默认适应窗口
      this.beginStay();
      this.contentSize = null;
      this.setControlsEnabled(false);
      this.applyZoom(this.model.setState(createInitialState()));
      if (showImage && block.svg) this.resetImage(block.svg);
    }
    root.dataset.plantumlBlockId = block.ownerKey;
    root.dataset.plantumlState = block.state;
    root.setAttribute('aria-busy', block.state === 'rendering' || block.state === 'stale' ? 'true' : 'false');
    this.titleEl.textContent = block.title || 'PlantUML 预览';
    this.titleEl.title = block.title;
    this.renderImage(showImage ? block.svg : null);
    this.renderStatus(block);
  }

  /** 是否展示图片：有 SVG 且不是错误/空块；渲染中/未更新也显示上一版旧图 */
  private shouldShowImage(block: FloatingBlockRef): boolean {
    return Boolean(block.svg) && block.state !== 'error' && block.state !== 'empty';
  }

  /** 重新挂载 SVG：释放旧 URL 并写入新 src，确保 onload 一定发生 */
  private resetImage(svg: string): void {
    const image = this.imageEl;
    if (!image) return;
    this.releaseImage();
    this.svg = svg;
    this.imageUrl = createSvgUrl(svg);
    image.src = this.imageUrl;
    image.hidden = false;
  }

  private renderImage(svg: string | null): void {
    const image = this.imageEl;
    if (!image) return;
    if (!svg) {
      // 无图：释放旧 URL 并清除内容尺寸，避免后续 fit/导出继续使用上一版结果
      if (this.svg !== null) this.releaseImage();
      this.contentSize = null;
      this.manualZoom = false;
      return;
    }
    if (svg === this.svg) {
      image.hidden = false;
      // 同一 SVG 重复渲染不触发 onload，这里补一次 fit 机会（用户手动缩放后不打扰）
      this.tryFit();
      return;
    }
    this.resetImage(svg);
  }

  private renderStatus(block: FloatingBlockRef): void {
    const busy = block.state === 'rendering' || block.state === 'stale';
    const showImage = this.shouldShowImage(block);
    // 错误态顶部标题与缩放工具条无意义：隐藏后只保留拖动区与关闭按钮
    if (this.toolbarEl) this.toolbarEl.hidden = block.state === 'error';
    if (this.titleEl) this.titleEl.hidden = block.state === 'error';
    if (this.progressEl) this.progressEl.hidden = !busy;
    if (this.badgeEl) {
      // 角标叠加在旧图上；无图时改由居中提示说明状态
      this.badgeEl.hidden = !busy || !showImage;
      this.badgeEl.textContent = busy ? '渲染中…' : '';
    }
    if (this.hintEl) {
      // 有旧图时只显示角标、不遮图；无图时才用居中提示
      const hint = busy && !showImage ? '渲染中…' : block.state === 'empty' ? '此代码块为空' : '';
      this.hintEl.textContent = hint;
      this.hintEl.hidden = hint === '';
    }
    this.renderError(block);
  }

  /** 错误态整块展示：语法错误且有源码时省略标题，直接源码面板、原因；无源码才回退诊断摘要 */
  private renderError(block: FloatingBlockRef): void {
    const errorEl = this.errorEl;
    if (!errorEl) return;
    const error = block.state === 'error' ? block.error : undefined;
    if (!error) {
      errorEl.hidden = true;
      return;
    }
    const title = createElement(this.doc, 'div', 'plantuml-error-title', '');
    const message = createElement(this.doc, 'div', 'plantuml-error-message', '');
    title.textContent = error.title;
    message.textContent = error.message;
    // 语法错误且有源码时不再重复标题：源码面板与原因已足够定位
    const children: HTMLElement[] = error.kind === 'syntax' && block.source?.trim() ? [] : [title];
    if (block.source?.trim()) {
      const source = createElement(this.doc, 'pre', 'plantuml-error-source', '');
      renderErrorSource(this.doc, source, block.source, error);
      children.push(source);
    } else {
      const detail = createElement(this.doc, 'div', 'plantuml-error-detail', '');
      detail.textContent = errorSummaryText(error);
      detail.hidden = detail.textContent === '';
      children.push(detail);
    }
    children.push(message);
    errorEl.replaceChildren(...children);
    errorEl.hidden = false;
  }

  // ---- 缩放（复用 zoom.ts） -------------------------------------------------

  private handleImageLoad(): void {
    const image = this.imageEl;
    // 旧图在释放后仍可能触发 load：没有当前 SVG 时忽略，避免写入过期尺寸
    if (!image || !this.svg) return;
    const natural: Size = { width: image.naturalWidth, height: image.naturalHeight };
    const size = isPositiveSize(natural) ? natural : readSvgSize(this.svg ?? '');
    // 控件可用性与尺寸解析解耦：读不到尺寸也不锁死按钮（回退 1:1）
    this.setControlsEnabled(true);
    if (!size) {
      this.contentSize = null;
      this.applyZoom(this.model.setState(createInitialState()));
      return;
    }
    this.contentSize = size;
    if (this.manualZoom) return;
    this.applyZoom(this.model.fit(this.measureViewport(), size));
  }

  /** 未手动缩放时按当前视口重新适应；没有内容尺寸时静默跳过 */
  private tryFit(): void {
    if (this.manualZoom || !this.contentSize) return;
    this.applyZoom(this.model.fit(this.measureViewport(), this.contentSize));
  }

  private handleFit(): void {
    this.manualZoom = false;
    if (!this.contentSize) return;
    this.applyZoom(this.model.fit(this.measureViewport(), this.contentSize));
  }

  private handleActualSize(): void {
    if (!this.controlsReady) return;
    this.manualZoom = true;
    this.applyZoom(this.model.actualSize());
  }

  private handleReset(): void {
    if (!this.controlsReady) return;
    this.manualZoom = false;
    this.applyZoom(this.model.reset());
  }

  private applyZoom(state: ZoomState): void {
    if (this.imageEl) {
      this.imageEl.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
    }
    if (this.percentEl) this.percentEl.textContent = formatPercent(state.scale);
  }

  private setControlsEnabled(enabled: boolean): void {
    this.controlsReady = enabled;
    for (const item of this.zoomButtons) item.disabled = !enabled;
  }

  private measureViewport(): Size {
    return {
      width: this.bodyEl?.clientWidth || DEFAULT_FLOATING_WIDTH,
      height: this.bodyEl?.clientHeight || DEFAULT_FLOATING_HEIGHT,
    };
  }

  // ---- 尺寸 ---------------------------------------------------------------

  /** 写回会话尺寸；null 表示恢复默认（正文高度回到默认值） */
  private applySize(size: FloatingSize | null): void {
    const root = this.root;
    if (!root) return;
    if (!size) {
      root.style.width = `${DEFAULT_FLOATING_WIDTH}px`;
      root.style.height = '';
      if (this.bodyEl) this.bodyEl.style.height = `${DEFAULT_FLOATING_HEIGHT}px`;
      return;
    }
    root.style.width = `${size.width}px`;
    root.style.height = `${size.height}px`;
    if (this.bodyEl) this.bodyEl.style.height = '';
  }

  /** resize 手势：写回尺寸、记忆并重算 fit 与位置夹紧 */
  private handleResize(size: FloatingSize): void {
    this.applySize(size);
    this.callbacks.onSizeChange(size);
    if (!this.manualZoom) this.tryFit();
    this.applyPosition(this.lastPosition);
  }

  // ---- 位置与拖动 -----------------------------------------------------------

  private applyPosition(position: FloatingPosition | null): void {
    const root = this.root;
    if (!root) return;
    const size = this.measureWindow();
    const viewport = this.viewport();
    const base = position ?? this.lastPosition ?? defaultFloatingPosition(viewport, size);
    const next = clampFloatingPosition(base, viewport, size);
    this.lastPosition = next;
    root.style.left = `${next.left}px`;
    root.style.top = `${next.top}px`;
    this.callbacks.onPositionChange(next);
  }

  /** 拖动中由手势模块回调：写 DOM 并同步状态机 */
  private applyDrag(position: FloatingPosition): void {
    this.lastPosition = position;
    if (this.root) {
      this.root.style.left = `${position.left}px`;
      this.root.style.top = `${position.top}px`;
    }
    this.callbacks.onPositionChange(position);
  }

  private measureWindow(): Size {
    return {
      width: this.root?.offsetWidth || DEFAULT_FLOATING_WIDTH,
      height: this.root?.offsetHeight || DEFAULT_FLOATING_HEIGHT,
    };
  }

  private viewport(): Size {
    return { width: this.win.innerWidth || 0, height: this.win.innerHeight || 0 };
  }

  private releaseImage(): void {
    if (this.imageUrl) {
      releaseSvgUrl(this.imageUrl);
      this.imageUrl = null;
    }
    this.svg = null;
    if (this.imageEl) {
      this.imageEl.hidden = true;
      this.imageEl.removeAttribute('src');
    }
  }
}
