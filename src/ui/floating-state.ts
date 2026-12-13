/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现浮窗会话状态机（显隐、绑定块、位置/尺寸记忆与按块停留关闭抑制）的纯函数，可脱离 DOM 单测。
 */

/** 浮窗左上角坐标（px），相对视口 */
export interface FloatingPosition {
  left: number;
  top: number;
}

/** 浮窗或视口尺寸（px） */
export interface FloatingSize {
  width: number;
  height: number;
}

/**
 * 浮窗会话状态。
 * position 为 null 表示尚未放置（首次出现走默认锚点）；size 为 null 表示使用默认尺寸。
 * `dismissed` 只抑制「当前停留」：光标离开该块即清除，重新进入视为新的预览意图。
 */
export interface FloatingState {
  visible: boolean;
  /** 当前绑定块；隐藏时保留，便于模式切回后立即恢复内容 */
  blockId: string | null;
  /** 会话内记忆的位置，不写入设置、不落盘 */
  position: FloatingPosition | null;
  /** 会话内记忆的窗口尺寸（拖动 resize 后写入），不写入设置、不落盘 */
  size: FloatingSize | null;
  /** 用户在当前停留内主动关闭过的块；离开该块或重新进入时清除 */
  dismissed: readonly string[];
}

/** 视口边缘留白（px） */
export const FLOATING_VIEWPORT_MARGIN = 8;

/** 浮窗默认宽度（px）：v2 无标题布局的根节点宽度 */
export const DEFAULT_FLOATING_WIDTH = 520;

/** 浮窗默认高度（px）：v2 无标题布局的根节点高度 */
export const DEFAULT_FLOATING_HEIGHT = 360;

/** 浮窗最小宽度（px）：再窄工具栏与图片都不可用 */
export const MIN_FLOATING_WIDTH = 320;

/** 浮窗最小高度（px） */
export const MIN_FLOATING_HEIGHT = 240;

/** 首次出现时距视口右侧/底部的偏移（px） */
const DEFAULT_INSET_RIGHT = 24;
const DEFAULT_INSET_BOTTOM = 48;

/** 新建空状态：隐藏、无绑定块、无位置、无尺寸、无关闭记录 */
export function createFloatingState(): FloatingState {
  return { visible: false, blockId: null, position: null, size: null, dismissed: [] };
}

/**
 * 内容推送：未被关闭的块保持显示；当前停留内被关闭的块保持隐藏。
 * 关闭抑制只对同一停留生效，离开/重新进入由 enterFloating / leaveFloating 清理。
 */
export function bindFloatingBlock(state: FloatingState, blockId: string): FloatingState {
  if (!blockId) return state;
  const visible = !state.dismissed.includes(blockId);
  if (state.visible === visible && state.blockId === blockId) return state;
  return { ...state, visible, blockId };
}

/** 光标进入块：清除该块的历史关闭记录并强制显示（重新进入也是新的预览意图） */
export function enterFloating(state: FloatingState, blockId: string): FloatingState {
  if (!blockId) return state;
  const dismissed = state.dismissed.filter((id) => id !== blockId);
  if (state.visible && state.blockId === blockId && dismissed.length === state.dismissed.length) {
    return state;
  }
  return { ...state, visible: true, blockId, dismissed };
}

/**
 * 光标离开块：清除该块的关闭抑制并隐藏浮窗（重新进入会再次显示）。
 * 隐藏只影响本次停留；关闭记录同步清除，避免下次进入被历史关闭拦截。
 */
export function leaveFloating(state: FloatingState, blockId: string): FloatingState {
  if (!blockId) return state;
  const dismissed = state.dismissed.filter((id) => id !== blockId);
  if (!state.visible && dismissed.length === state.dismissed.length) return state;
  return { ...state, visible: false, dismissed };
}

/** 切换预览模式或外部请求隐藏：保留位置、尺寸、绑定块与关闭记录 */
export function hideFloating(state: FloatingState): FloatingState {
  if (!state.visible) return state;
  return { ...state, visible: false };
}

/** 用户点击关闭：隐藏并把当前块加入本次停留的关闭名单 */
export function closeFloating(state: FloatingState): FloatingState {
  const blockId = state.blockId;
  if (!blockId) return hideFloating(state);
  if (state.dismissed.includes(blockId)) return hideFloating(state);
  return {
    visible: false,
    blockId,
    position: state.position,
    size: state.size,
    dismissed: [...state.dismissed, blockId],
  };
}

/** 写入拖动后的位置；位置未变化时返回原引用，避免无意义的 DOM 写入 */
export function moveFloating(state: FloatingState, position: FloatingPosition): FloatingState {
  const left = toFinite(position.left);
  const top = toFinite(position.top);
  if (state.position && state.position.left === left && state.position.top === top) return state;
  return { ...state, position: { left, top } };
}

/** 写入调整后的尺寸；尺寸不变时返回原引用 */
export function resizeFloating(state: FloatingState, size: FloatingSize): FloatingState {
  const width = Math.max(0, toFinite(size.width));
  const height = Math.max(0, toFinite(size.height));
  if (state.size && state.size.width === width && state.size.height === height) return state;
  return { ...state, size: { width, height } };
}

/** 该块是否已在本次停留内被用户关闭 */
export function isFloatingDismissed(state: FloatingState, blockId: string): boolean {
  return state.dismissed.includes(blockId);
}

/** 把尺寸夹紧到 [最小尺寸, 视口内]；视口过小时退回最小尺寸，避免出现 0 宽高 */
export function clampFloatingSize(size: FloatingSize, viewport: FloatingSize): FloatingSize {
  const margin = FLOATING_VIEWPORT_MARGIN;
  const vw = Math.max(0, toFinite(viewport.width));
  const vh = Math.max(0, toFinite(viewport.height));
  const maxWidth = Math.max(MIN_FLOATING_WIDTH, vw - margin * 2);
  const maxHeight = Math.max(MIN_FLOATING_HEIGHT, vh - margin * 2);
  return {
    width: Math.min(Math.max(toFinite(size.width), MIN_FLOATING_WIDTH), maxWidth),
    height: Math.min(Math.max(toFinite(size.height), MIN_FLOATING_HEIGHT), maxHeight),
  };
}

/** 把位置夹紧到视口内（四周保留边距）；视口或尺寸非法时按 0 处理，不会产生负值溢出 */
export function clampFloatingPosition(
  position: FloatingPosition,
  viewport: FloatingSize,
  size: FloatingSize,
): FloatingPosition {
  const margin = FLOATING_VIEWPORT_MARGIN;
  const vw = Math.max(0, toFinite(viewport.width));
  const vh = Math.max(0, toFinite(viewport.height));
  const w = Math.max(0, toFinite(size.width));
  const h = Math.max(0, toFinite(size.height));
  // 窗口比浮窗还窄时只保证左上边距，仍允许看到左上部分
  const maxLeft = Math.max(margin, vw - w - margin);
  const maxTop = Math.max(margin, vh - h - margin);
  return {
    left: Math.min(Math.max(toFinite(position.left), margin), maxLeft),
    top: Math.min(Math.max(toFinite(position.top), margin), maxTop),
  };
}

/** 首次出现的默认位置：视口右下角，再夹紧到可视区域 */
export function defaultFloatingPosition(viewport: FloatingSize, size: FloatingSize): FloatingPosition {
  const width = toFinite(size.width) || DEFAULT_FLOATING_WIDTH;
  const height = toFinite(size.height) || DEFAULT_FLOATING_HEIGHT;
  return clampFloatingPosition(
    {
      left: toFinite(viewport.width) - width - DEFAULT_INSET_RIGHT,
      top: toFinite(viewport.height) - height - DEFAULT_INSET_BOTTOM,
    },
    viewport,
    { width, height },
  );
}

function toFinite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
