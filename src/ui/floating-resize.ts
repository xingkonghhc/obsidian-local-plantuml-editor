/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 绑定浮窗右下角拖拽调整尺寸的指针手势，并把结果夹紧到 [最小尺寸, 视口]。
 */

import { clampFloatingSize, type FloatingSize } from './floating-state';

/** 调整尺寸所需的最小依赖；视图只提供测量与写回，不再处理指针细节 */
export interface FloatingResizeOptions {
  /** 当前视口尺寸（用于上限夹紧） */
  getViewport: () => FloatingSize;
  /** 当前浮窗尺寸（拖拽起点） */
  getSize: () => FloatingSize;
  /** 每次移动后的夹紧尺寸 */
  onResize: (size: FloatingSize) => void;
}

/** 拖拽调整尺寸的起始快照 */
interface ResizeSession {
  pointerId: number;
  startX: number;
  startY: number;
  width: number;
  height: number;
}

/**
 * 在 handle 上绑定 pointer 手势，拖动时通过 onResize 写回尺寸。
 * 返回解绑函数；卸载后不再响应任何事件。
 */
export function attachFloatingResize(
  handle: HTMLElement,
  host: HTMLElement,
  options: FloatingResizeOptions,
): () => void {
  let session: ResizeSession | null = null;

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    // 阻止焦点转移：调整尺寸时编辑器光标保持在原处
    event.preventDefault();
    event.stopPropagation();
    const size = options.getSize();
    session = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: size.width,
      height: size.height,
    };
    host.classList.add('is-resizing');
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时退化为普通冒泡事件
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    options.onResize(clampFloatingSize(
      {
        width: session.width + event.clientX - session.startX,
        height: session.height + event.clientY - session.startY,
      },
      options.getViewport(),
    ));
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (!session || event.pointerId !== session.pointerId) return;
    session = null;
    host.classList.remove('is-resizing');
    try {
      handle.releasePointerCapture(event.pointerId);
    } catch {
      // 已自动释放时忽略
    }
  };

  handle.addEventListener('pointerdown', onPointerDown);
  handle.addEventListener('pointermove', onPointerMove);
  handle.addEventListener('pointerup', onPointerEnd);
  handle.addEventListener('pointercancel', onPointerEnd);

  return () => {
    handle.removeEventListener('pointerdown', onPointerDown);
    handle.removeEventListener('pointermove', onPointerMove);
    handle.removeEventListener('pointerup', onPointerEnd);
    handle.removeEventListener('pointercancel', onPointerEnd);
    session = null;
    host.classList.remove('is-resizing');
  };
}
