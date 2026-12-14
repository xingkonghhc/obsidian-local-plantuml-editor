/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供查看器与浮窗共用的纯数学缩放/平移模型、CSS 变量写入与一层薄 DOM 手势绑定。
 */

/** 缩放与平移状态；tx/ty 为屏幕 px，变换原点为 0 0 */
export interface ZoomState {
  scale: number;
  tx: number;
  ty: number;
}

/** 图片或视口尺寸 */
export interface Size {
  width: number;
  height: number;
}

/** 屏幕坐标点（缩放锚点） */
export interface Point {
  x: number;
  y: number;
}

/** 最小缩放：10% */
export const ZOOM_MIN = 0.1;

/** 最大缩放：800% */
export const ZOOM_MAX = 8;

/** 每格滚轮的缩放系数 */
export const ZOOM_STEP = 1.15;

/** 适应窗口时四周留白（px） */
export const FIT_PADDING = 24;

// ---------------------------------------------------------------------------
// 纯数学模型（不读全局、不碰 DOM，可单测）
// ---------------------------------------------------------------------------

/** 初始状态：1:1、无偏移 */
export function createInitialState(): ZoomState {
  return { scale: 1, tx: 0, ty: 0 };
}

/** 把缩放比例夹紧到 [ZOOM_MIN, ZOOM_MAX]；非法值退回 1 */
export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
}

/**
 * 以 anchor 为锚点缩放 factor 倍。
 * 不变式：锚点对应的图坐标在缩放前后保持在同一屏幕位置。
 */
export function zoomAt(state: ZoomState, factor: number, anchor: Point): ZoomState {
  const current = clampScale(state.scale);
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const nextScale = clampScale(current * safeFactor);
  const ratio = nextScale / current;
  return {
    scale: nextScale,
    tx: anchor.x - (anchor.x - state.tx) * ratio,
    ty: anchor.y - (anchor.y - state.ty) * ratio,
  };
}

/** 按屏幕像素平移 */
export function panBy(state: ZoomState, dx: number, dy: number): ZoomState {
  return {
    scale: state.scale,
    tx: state.tx + (Number.isFinite(dx) ? dx : 0),
    ty: state.ty + (Number.isFinite(dy) ? dy : 0),
  };
}

/**
 * 适应窗口的缩放比例：min((vw-2p)/iw, (vh-2p)/ih)，再夹紧到合法区间。
 * 尺寸非法时返回 1，避免除零与负缩放。
 */
export function fitScale(image: Size, viewport: Size, padding: number = FIT_PADDING): number {
  if (!isPositiveSize(image) || !isPositiveSize(viewport)) return 1;
  const pad = Number.isFinite(padding) ? Math.max(0, padding) : 0;
  const availableWidth = Math.max(0, viewport.width - pad * 2);
  const availableHeight = Math.max(0, viewport.height - pad * 2);
  if (availableWidth <= 0 || availableHeight <= 0) return ZOOM_MIN;
  return clampScale(Math.min(availableWidth / image.width, availableHeight / image.height));
}

/** 适应窗口并居中；padding 可覆盖默认留白，浮窗传入画布内边距 */
export function toFit(
  state: ZoomState,
  image: Size,
  viewport: Size,
  padding: number = FIT_PADDING,
): ZoomState {
  const scale = fitScale(image, viewport, padding);
  return {
    scale,
    tx: (viewport.width - image.width * scale) / 2,
    ty: (viewport.height - image.height * scale) / 2,
  };
}

/** 以视口中心为锚点切到 1:1（不重置已有平移） */
export function toOneToOne(state: ZoomState, image: Size, viewport: Size): ZoomState {
  const current = clampScale(state.scale);
  const anchor: Point = { x: viewport.width / 2, y: viewport.height / 2 };
  const ratio = 1 / current;
  return {
    scale: 1,
    tx: anchor.x - (anchor.x - state.tx) * ratio,
    ty: anchor.y - (anchor.y - state.ty) * ratio,
  };
}

/** 回到打开时记录的初始状态 */
export function toReset(initial: ZoomState): ZoomState {
  return { scale: clampScale(initial.scale), tx: initial.tx, ty: initial.ty };
}

/** 缩放比例 → '137%'；非数字退回 '100%' */
export function formatPercent(scale: number): string {
  if (!Number.isFinite(scale)) return '100%';
  return `${Math.round(scale * 100)}%`;
}

/** 把缩放状态写为 CSS 变量；transform 表达式固定在 styles.css，调用方不得拼接字符串 */
export function applyZoomVars(el: HTMLElement, state: ZoomState): void {
  el.setCssProps({
    '--plantuml-zoom-x': `${state.tx}px`,
    '--plantuml-zoom-y': `${state.ty}px`,
    '--plantuml-zoom-scale': String(state.scale),
  });
}

// ---------------------------------------------------------------------------
// 有状态封装（viewer / floating 均可直接持有）
// ---------------------------------------------------------------------------

/**
 * 围绕纯函数的状态容器：统一维护当前状态、fit 基准与视口/内容尺寸。
 * 所有方法都返回状态副本，调用方无需关心内部引用。
 */
export class ZoomModel {
  private currentState: ZoomState = createInitialState();
  private initialState: ZoomState = createInitialState();
  private viewport: Size = { width: 0, height: 0 };
  private content: Size = { width: 0, height: 0 };

  /** 当前状态副本 */
  get state(): ZoomState {
    return { ...this.currentState };
  }

  /** 按视口与内容尺寸适应窗口，并记为本轮重置基准；padding 默认沿用查看器留白 */
  fit(viewport: Size, content: Size, padding: number = FIT_PADDING): ZoomState {
    this.viewport = { width: viewport.width, height: viewport.height };
    this.content = { width: content.width, height: content.height };
    return this.commit(toFit(this.currentState, this.content, this.viewport, padding), true);
  }

  /** 以视口中心为锚切到 1:1 */
  actualSize(): ZoomState {
    return this.commit(toOneToOne(this.currentState, this.content, this.viewport));
  }

  /** 回到本轮 fit 记录的初始状态 */
  reset(): ZoomState {
    return this.commit(toReset(this.initialState));
  }

  /** 按滚轮增量缩放：delta < 0 放大，delta > 0 缩小，0 保持不变 */
  zoomAt(anchor: Point, delta: number): ZoomState {
    const factor = delta < 0 ? ZOOM_STEP : delta > 0 ? 1 / ZOOM_STEP : 1;
    return this.commit(zoomAtState(this.currentState, factor, anchor));
  }

  /** 按屏幕像素平移 */
  panBy(dx: number, dy: number): ZoomState {
    return this.commit(panByState(this.currentState, dx, dy));
  }

  /** 夹紧当前缩放比例 */
  clamp(): ZoomState {
    return this.commit(this.currentState);
  }

  /** 直接写回由手势算出的状态；scale 会被夹紧 */
  setState(next: ZoomState): ZoomState {
    return this.commit(next);
  }

  private commit(next: ZoomState, recordInitial = false): ZoomState {
    this.currentState = normalizeState(next);
    if (recordInitial) this.initialState = { ...this.currentState };
    return { ...this.currentState };
  }
}

// 类方法内避免与同名纯函数混淆（方法名不进入词法作用域，这里显式起别名）。
const zoomAtState = zoomAt;
const panByState = panBy;

// ---------------------------------------------------------------------------
// 薄 DOM 手势绑定（viewer 与 floating 共用）
// ---------------------------------------------------------------------------

/** 手势绑定的注入项；每次事件都重新读取状态，避免闭包持有过期值 */
export interface ZoomGestureOptions {
  getState: () => ZoomState;
  onChange: (next: ZoomState) => void;
  /** 关闭拖动平移（只保留 Ctrl/Cmd + 滚轮），默认开启 */
  enablePan?: boolean;
}

/**
 * 绑定 Ctrl/Cmd + 滚轮缩放与指针拖动平移。
 * 未按修饰键的滚轮完全放行，不调用 preventDefault，因此不会劫持笔记滚动。
 * 返回解绑函数；调用后不再响应任何事件。
 */
export function attachZoomGesture(el: HTMLElement, opts: ZoomGestureOptions): () => void {
  let activePointer: number | null = null;
  let lastX = 0;
  let lastY = 0;

  const onWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey && !event.metaKey) return;
    // 阻止页面滚动与 Obsidian 的其他滚轮处理
    event.preventDefault();
    event.stopPropagation();
    const rect = el.getBoundingClientRect();
    const anchor: Point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
    opts.onChange(zoomAt(opts.getState(), factor, anchor));
  };

  const isInteractiveTarget = (target: EventTarget | null): boolean => {
    const node = target as HTMLElement | null;
    return !!node?.closest?.('button, a, input, textarea, select, [contenteditable="true"]');
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || opts.enablePan === false) return;
    if (isInteractiveTarget(event.target)) return;
    activePointer = event.pointerId;
    lastX = event.clientX;
    lastY = event.clientY;
    el.classList.add('is-dragging');
    if (typeof el.setPointerCapture === 'function') {
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // 指针已失效时忽略：后续仍可依靠冒泡的 pointermove
      }
    }
    event.preventDefault();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (activePointer === null || event.pointerId !== activePointer) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    if (dx === 0 && dy === 0) return;
    lastX = event.clientX;
    lastY = event.clientY;
    event.preventDefault();
    opts.onChange(panBy(opts.getState(), dx, dy));
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (activePointer === null || event.pointerId !== activePointer) return;
    activePointer = null;
    el.classList.remove('is-dragging');
    if (typeof el.releasePointerCapture === 'function') {
      try {
        el.releasePointerCapture(event.pointerId);
      } catch {
        // 已自动释放时忽略
      }
    }
  };

  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', onPointerEnd);
  el.addEventListener('pointercancel', onPointerEnd);
  el.addEventListener('lostpointercapture', onPointerEnd);

  return () => {
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('pointerdown', onPointerDown);
    el.removeEventListener('pointermove', onPointerMove);
    el.removeEventListener('pointerup', onPointerEnd);
    el.removeEventListener('pointercancel', onPointerEnd);
    el.removeEventListener('lostpointercapture', onPointerEnd);
    activePointer = null;
    el.classList.remove('is-dragging');
  };
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/** 尺寸是否为有限正数 */
function isPositiveSize(size: Size): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

/** 归一化外部写回的状态：夹紧缩放，非法平移退回 0 */
function normalizeState(state: ZoomState): ZoomState {
  return {
    scale: clampScale(state.scale),
    tx: Number.isFinite(state.tx) ? state.tx : 0,
    ty: Number.isFinite(state.ty) ? state.ty : 0,
  };
}
