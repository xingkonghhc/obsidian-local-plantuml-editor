/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现浮窗视图层：无标题内容布局、悬停控件、拖动与尺寸夹紧、适应窗口缩放、状态与错误摘要。
 */

import type { FloatingBlockRef } from '../types';
import { attachDiagramMenu, openDiagramMenu } from '../export/menu';
import {
  DEFAULT_FLOATING_HEIGHT, DEFAULT_FLOATING_WIDTH, clampFloatingPosition, defaultFloatingPosition,
  type FloatingPosition, type FloatingSize,
} from './floating-state';
import { attachFloatingResize } from './floating-resize';
import { attachFloatingDrag, type FloatingDragHandle } from './floating-drag';
import {
  createElement,
  createSvgUrl,
  isPositiveSize,
  readSvgSize,
  releaseSvgUrl,
} from './floating-dom';
import { FloatingChromeIntro, createFloatingChrome, type FloatingChromeRefs } from './floating-chrome';
import { hasFloatingImage, renderFloatingStatus } from './floating-status';
import {
  ZoomModel, attachZoomGesture, createInitialState, formatPercent,
  type Size, type ZoomState,
} from './zoom';

/** 浮窗 fit 留白：画布自身另有 12px 内边距，合计 24px 与 v1 的视觉留白连续 */
const FIT_PADDING = 12;

/** jsdom/未布局时的画布回退尺寸：根 520×360 去掉 1px 边框与 12px 内边距 */
const FALLBACK_CANVAS_SIZE: Size = {
  width: DEFAULT_FLOATING_WIDTH - 26,
  height: DEFAULT_FLOATING_HEIGHT - 26,
};

/** 浮窗视图回调；视图不持有会话状态，只把用户动作回传控制器 */
export interface FloatingViewCallbacks {
  /** 点击关闭按钮或受限 Esc */
  onClose: () => void;
  /** 双击图片或工具栏「查看器」：交给查看器打开 */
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
  private chrome: FloatingChromeRefs | null = null;
  private canvasEl: HTMLElement | null = null;
  private imageEl: HTMLImageElement | null = null;
  private hintEl: HTMLElement | null = null;
  private errorEl: HTMLElement | null = null;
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
  private readonly intro: FloatingChromeIntro;

  private readonly onResize = (): void => { if (this.root?.isConnected) this.applyPosition(this.lastPosition); };

  /** Esc 受限绑定：只在指针/焦点已进入并且没有其他模态时收起，且不拦截宿主行为 */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.isComposing || event.repeat) return;
    const root = this.root;
    if (!root?.isConnected) return;
    if (this.doc.querySelector('.modal-container, .menu')) return;
    if (!this.isHoveredOrFocused(root)) return;
    this.callbacks.onClose();
  };

  constructor(doc: Document, win: Window, callbacks: FloatingViewCallbacks) {
    this.doc = doc;
    this.win = win;
    this.callbacks = callbacks;
    this.intro = new FloatingChromeIntro(win);
  }

  /** 显示并渲染块内容；position 为 null 时使用默认右下角锚点 */
  show(block: FloatingBlockRef, position: FloatingPosition | null, options: FloatingShowOptions = {}): void {
    this.ensureDom();
    this.mount();
    if (options.size !== undefined) this.applySize(options.size);
    if (options.resetFit) {
      this.beginStay();
      this.intro.start(this.root);
    }
    this.render(block);
    if (options.resetFit) this.tryFit();
    this.applyPosition(position);
  }

  /** 移出 DOM，保留位置、尺寸与已建好的节点，便于下次立即恢复 */
  hide(): void {
    this.drag?.cancel();
    this.intro.stop();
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
    this.intro.stop();
    this.win.removeEventListener('resize', this.onResize);
    this.doc.removeEventListener('keydown', this.onKeyDown, true);
    this.releaseImage();
    this.root?.remove();
    this.root = null;
    this.chrome = null;
    this.canvasEl = null;
    this.imageEl = null;
    this.hintEl = null;
    this.errorEl = null;
    this.zoomButtons = [];
    this.current = null;
    this.boundOwnerKey = null;
  }

  // ---- DOM -----------------------------------------------------------------

  private ensureDom(): void {
    if (this.root) return;
    const doc = this.doc;

    // 根节点只写几何与状态；边框、圆角、阴影、悬停显隐全部在 styles.css
    const root = createElement(doc, 'div', 'plantuml-floating',
      `width:${DEFAULT_FLOATING_WIDTH}px;height:${DEFAULT_FLOATING_HEIGHT}px;`);
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'PlantUML 预览');
    root.setAttribute('aria-keyshortcuts', 'Escape');
    // 不进入 Tab 序列，也从不调用 focus()：打开浮窗不得抢走编辑器焦点
    root.tabIndex = -1;
    this.root = root;
    this.chrome = createFloatingChrome(doc);

    const body = createElement(doc, 'div', 'plantuml-floating-body');
    const canvas = createElement(doc, 'div', 'plantuml-floating-canvas');
    this.canvasEl = canvas;
    const image = createElement(doc, 'img', 'plantuml-floating-image');
    image.draggable = false;
    image.hidden = true;
    image.onload = (): void => this.handleImageLoad();
    this.imageEl = image;
    canvas.appendChild(image);

    this.hintEl = createElement(doc, 'div', 'plantuml-floating-hint');
    this.hintEl.setAttribute('role', 'status');
    this.hintEl.setAttribute('aria-live', 'polite');
    this.hintEl.hidden = true;
    this.errorEl = createElement(doc, 'div', 'plantuml-error');
    this.errorEl.hidden = true;
    body.append(canvas, this.hintEl, this.errorEl);

    const chrome = this.chrome;
    chrome.strip.title = '拖动移动浮窗';
    root.append(
      body,
      chrome.strip,
      chrome.close,
      chrome.toolbar,
      chrome.progress,
      chrome.badge,
      chrome.resize,
    );

    chrome.close.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.callbacks.onClose();
    });
    this.zoomButtons = [chrome.buttons.fit, chrome.buttons.actual, chrome.buttons.reset];
    chrome.buttons.fit.addEventListener('click', (event) => { event.preventDefault(); this.handleFit(); });
    chrome.buttons.actual.addEventListener('click', (event) => { event.preventDefault(); this.handleActualSize(); });
    chrome.buttons.reset.addEventListener('click', (event) => { event.preventDefault(); this.handleReset(); });
    chrome.buttons.copy.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openCopyMenu();
    });
    chrome.buttons.viewer.addEventListener('click', (event) => {
      event.preventDefault();
      this.handleOpenViewer();
    });

    // 缩放/平移与右键菜单都复用现成模块，浮窗不重复实现；二者都绑画布，锚点不含 12px 内边距
    this.detachGesture = attachZoomGesture(canvas, {
      getState: () => this.model.state,
      onChange: (next: ZoomState) => {
        this.manualZoom = true;
        this.setFitActive(false);
        this.applyZoom(this.model.setState(next));
      },
      enablePan: true,
    });
    this.detachMenu = attachDiagramMenu(canvas, () => (this.current?.state === 'ready' ? this.svg : null));
    this.detachResize = attachFloatingResize(chrome.resize, root, {
      getViewport: () => this.viewport(),
      getSize: () => this.measureWindow(),
      onResize: (size) => this.handleResize(size),
    });
    canvas.addEventListener('dblclick', (event) => {
      event.preventDefault();
      // 双击只在就绪且带图时取图：渲染中虽展示旧图，但不把它交给查看器
      this.handleOpenViewer();
    });
    this.drag = attachFloatingDrag(chrome.strip, root, {
      getPosition: () => this.lastPosition,
      getViewport: () => this.viewport(),
      getSize: () => this.measureWindow(),
      onMove: (position) => this.applyDrag(position),
    });
    this.doc.addEventListener('keydown', this.onKeyDown, true);
    this.win.addEventListener('resize', this.onResize);
    this.setControlsEnabled(false);
  }

  /** 隐藏时移出 DOM（而不是仅 display:none），确保不拦截任何键盘/指针事件 */
  private mount(): void {
    const root = this.root;
    if (!root) return;
    if (!root.isConnected) this.doc.body.appendChild(root);
    root.style.display = 'block';
  }

  // ---- 内容渲染（只消费 processor 推送，不发起渲染） -------------------------

  /** 新的一次停留：清除手动缩放标记，让后续内容/尺寸变化重新 fit */
  private beginStay(): void { this.manualZoom = false; }

  private render(block: FloatingBlockRef): void {
    const root = this.root;
    const chrome = this.chrome;
    if (!root || !chrome) return;
    const changed = this.boundOwnerKey !== block.ownerKey;
    // 除错误/空块外都展示当前图：rendering/stale 保留上一版，避免闪空白
    const showImage = hasFloatingImage(block);
    this.boundOwnerKey = block.ownerKey;
    this.current = block;
    if (changed) {
      // 切换绑定块：重置缩放并强制重新读取自然尺寸，保证新块默认适应窗口
      this.beginStay();
      this.contentSize = null;
      this.setControlsEnabled(false);
      this.setFitActive(false);
      this.applyZoom(this.model.setState(createInitialState()));
      if (showImage && block.svg) this.resetImage(block.svg);
    }
    const title = block.title.trim();
    root.dataset.plantumlBlockId = block.ownerKey;
    root.dataset.plantumlState = block.state;
    root.setAttribute('aria-busy', block.state === 'rendering' || block.state === 'stale' ? 'true' : 'false');
    // 无标题栏：标题降级为对话框名称与拖动条 tooltip，视觉上只留图
    root.setAttribute('aria-label', title ? `PlantUML 预览：${title}` : 'PlantUML 预览');
    chrome.strip.title = title || '拖动移动浮窗';
    if (this.imageEl) this.imageEl.alt = title ? `PlantUML 图：${title}` : 'PlantUML 图';
    this.renderImage(showImage ? block.svg : null);
    renderFloatingStatus(this.doc, block, { chrome, hint: this.hintEl, error: this.errorEl });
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
      this.setFitActive(false);
      this.applyZoom(this.model.setState(createInitialState()));
      return;
    }
    this.contentSize = size;
    if (this.manualZoom) return;
    this.applyZoom(this.model.fit(this.measureViewport(), size, FIT_PADDING));
    this.setFitActive(true);
  }

  /** 未手动缩放时按当前视口重新适应；没有内容尺寸时静默跳过 */
  private tryFit(): void {
    if (this.manualZoom || !this.contentSize) return;
    this.applyZoom(this.model.fit(this.measureViewport(), this.contentSize, FIT_PADDING));
    this.setFitActive(true);
  }

  private handleFit(): void {
    this.manualZoom = false;
    if (!this.contentSize) return;
    this.applyZoom(this.model.fit(this.measureViewport(), this.contentSize, FIT_PADDING));
    this.setFitActive(true);
  }

  private handleActualSize(): void {
    if (!this.controlsReady) return;
    this.manualZoom = true;
    this.setFitActive(false);
    this.applyZoom(this.model.actualSize());
  }

  private handleReset(): void {
    if (!this.controlsReady) return;
    this.manualZoom = false;
    this.applyZoom(this.model.reset());
    // 重置回到本轮 fit 基准，因此视为处于适应窗口状态
    this.setFitActive(true);
  }

  private applyZoom(state: ZoomState): void {
    if (this.imageEl) {
      this.imageEl.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
    }
    if (this.chrome) this.chrome.percent.textContent = formatPercent(state.scale);
  }

  private setControlsEnabled(enabled: boolean): void {
    this.controlsReady = enabled;
    for (const item of this.zoomButtons) item.disabled = !enabled;
  }

  /** 适应窗口按钮的激活态：仅标记视觉，不改变可用性 */
  private setFitActive(active: boolean): void {
    this.chrome?.buttons.fit.classList.toggle('is-active', active);
  }

  private measureViewport(): Size {
    return {
      width: this.canvasEl?.clientWidth || FALLBACK_CANVAS_SIZE.width,
      height: this.canvasEl?.clientHeight || FALLBACK_CANVAS_SIZE.height,
    };
  }

  /** 工具栏「复制」：以按钮位置为锚点打开既有两项菜单，复用剪贴板逻辑 */
  private openCopyMenu(): void {
    if (this.current?.state !== 'ready' || !this.svg) return;
    const rect = this.chrome?.buttons.copy.getBoundingClientRect();
    const anchor = new MouseEvent('contextmenu', {
      clientX: rect ? rect.left + rect.width / 2 : 0,
      clientY: rect ? rect.bottom : 0,
    });
    openDiagramMenu(anchor, this.svg);
  }

  /** 仅 ready 的新图交给查看器；stale/rendering 展示的旧图不打开 */
  private handleOpenViewer(): void {
    const block = this.current;
    if (block && block.state === 'ready' && block.svg) this.callbacks.onOpenViewer(block);
  }

  // ---- 尺寸 ---------------------------------------------------------------

  /** 写回会话尺寸；null 表示恢复默认根节点尺寸 */
  private applySize(size: FloatingSize | null): void {
    const root = this.root;
    if (!root) return;
    const next = size ?? { width: DEFAULT_FLOATING_WIDTH, height: DEFAULT_FLOATING_HEIGHT };
    root.style.width = `${next.width}px`;
    root.style.height = `${next.height}px`;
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

  // ---- 悬停控件自介与 Esc 辅助 ----------------------------------------------

  /** 指针悬停或焦点已在窗内；jsdom 无 :hover 时只依赖 activeElement */
  private isHoveredOrFocused(root: HTMLElement): boolean {
    let hovered = false;
    try {
      hovered = root.matches(':hover');
    } catch {
      hovered = false;
    }
    return hovered || root.contains(this.doc.activeElement);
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
