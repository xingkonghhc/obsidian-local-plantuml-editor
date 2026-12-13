/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 绑定浮窗头部拖动位置的指针手势，负责起始快照、位置夹紧与拖动态样式。
 */

import {
  clampFloatingPosition,
  defaultFloatingPosition,
  type FloatingPosition,
  type FloatingSize,
} from './floating-state';
import { isInteractiveTarget } from './floating-dom';

/** 头部拖动所需的最小依赖；视图只提供测量与写回 */
export interface FloatingDragOptions {
  /** 当前记忆位置；null 时按默认锚点开始 */
  getPosition: () => FloatingPosition | null;
  /** 视口尺寸 */
  getViewport: () => FloatingSize;
  /** 浮窗尺寸 */
  getSize: () => FloatingSize;
  /** 拖动过程中的夹紧位置 */
  onMove: (position: FloatingPosition) => void;
}

/** 头部拖动时的起始快照 */
interface DragSession {
  pointerId: number;
  startX: number;
  startY: number;
  left: number;
  top: number;
}

/** 拖动绑定句柄：detach 永久解绑，cancel 只结束当前拖动 */
export interface FloatingDragHandle {
  detach: () => void;
  cancel: () => void;
}

/**
 * 在 header 上绑定拖动；返回句柄。
 * 拖动的落点由调用方写回 DOM 与状态机，模块本身不触碰样式。
 */
export function attachFloatingDrag(
  header: HTMLElement,
  host: HTMLElement,
  options: FloatingDragOptions,
): FloatingDragHandle {
  let session: DragSession | null = null;

  const cancel = (): void => {
    if (!session) return;
    const pointerId = session.pointerId;
    session = null;
    host.classList.remove('is-dragging');
    try {
      header.releasePointerCapture(pointerId);
    } catch {
      // 已自动释放时忽略
    }
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || isInteractiveTarget(event.target)) return;
    const position = options.getPosition()
      ?? defaultFloatingPosition(options.getViewport(), options.getSize());
    // preventDefault 阻止焦点转移：拖动浮窗时编辑器光标保持在原处
    event.preventDefault();
    event.stopPropagation();
    session = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: position.left,
      top: position.top,
    };
    host.classList.add('is-dragging');
    try {
      header.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时退化为普通冒泡事件
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    options.onMove(clampFloatingPosition(
      {
        left: session.left + event.clientX - session.startX,
        top: session.top + event.clientY - session.startY,
      },
      options.getViewport(),
      options.getSize(),
    ));
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (!session || event.pointerId !== session.pointerId) return;
    cancel();
  };

  header.addEventListener('pointerdown', onPointerDown);
  header.addEventListener('pointermove', onPointerMove);
  header.addEventListener('pointerup', onPointerEnd);
  header.addEventListener('pointercancel', onPointerEnd);

  return {
    cancel,
    detach: () => {
      header.removeEventListener('pointerdown', onPointerDown);
      header.removeEventListener('pointermove', onPointerMove);
      header.removeEventListener('pointerup', onPointerEnd);
      header.removeEventListener('pointercancel', onPointerEnd);
      cancel();
    },
  };
}
