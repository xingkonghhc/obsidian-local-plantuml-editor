/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现浮窗控制器：消费 processor 的 activeBlock、驱动会话状态机并注册单实例视图。
 */

import type { Plugin } from 'obsidian';
import type { FloatingApi, FloatingBlockRef, PreviewMode } from '../types';
import {
  bindFloatingBlock,
  closeFloating,
  createFloatingState,
  enterFloating,
  hideFloating,
  leaveFloating,
  moveFloating,
  resizeFloating,
  type FloatingState,
} from './floating-state';
import { FloatingView } from './floating-view';
import { getActiveBlock, onActiveBlockChange, syncActivePlantumlBlock } from '../view/processor';
import { openViewer } from './viewer';

/** 浮窗运行环境；registerFloating 负责把可选依赖补成完整实现 */
interface FloatingRuntime {
  doc: Document;
  win: Window;
  /** 读取当前预览模式 */
  getPreviewMode: () => PreviewMode;
  /** 当前活动块（processor 暴露） */
  getActiveBlock: () => FloatingBlockRef | null;
  /** 活动块订阅；返回取消订阅函数 */
  subscribeActiveBlock: (listener: (block: FloatingBlockRef | null) => void) => () => void;
  /** 立即求值当前光标块 */
  syncActiveBlock: () => void;
  /** 双击打开查看器 */
  openViewer: (svg: string, input: { title: string; ownerKey: string }) => void;
}

/** 浮窗依赖；全部可选，未注入时复用 processor/viewer 的默认实现 */
export type FloatingDeps = Partial<FloatingRuntime> & {
  /** 设置广播订阅；组合根注入后模式切换可即时显隐 */
  onPreviewModeChange?: (listener: (mode: PreviewMode) => void) => () => void;
};

/** 对外控制器：FloatingApi 的超集，组合根可据此推送模式或主动重算 */
export interface FloatingController extends FloatingApi {
  /** 模式切换后立即 show/hide；切回 floating 时重新求值当前光标块 */
  setPreviewMode(mode: PreviewMode): void;
  /** 只同步模式（不重扫光标），供设置下拉等 change 事件兜底 */
  syncMode(): void;
  /** 重新读取模式并求值当前块（关闭设置页、窗口切换等兜底时机） */
  refresh(): void;
}

/** 模块级单实例；重复 register 时复用，避免挂出两个浮层 */
let activeController: FloatingController | null = null;

class FloatingPreview implements FloatingController {
  private readonly runtime: FloatingRuntime;
  private readonly view: FloatingView;
  private state: FloatingState = createFloatingState();
  private mode: PreviewMode = 'floating';
  private destroyed = false;

  constructor(runtime: FloatingRuntime) {
    this.runtime = runtime;
    this.mode = this.readMode();
    this.view = new FloatingView(runtime.doc, runtime.win, {
      onClose: () => this.close(),
      onOpenViewer: (block) => this.openInViewer(block),
      onPositionChange: (position) => {
        this.state = moveFloating(this.state, position);
      },
      onSizeChange: (size) => {
        this.state = resizeFloating(this.state, size);
      },
    });
  }

  // ---- FloatingApi ---------------------------------------------------------

  /** processor 推送活动块：同块更新只换内容，切块由视图重置缩放 */
  bindTo(block: FloatingBlockRef): void {
    if (this.destroyed) return;
    // processor 在 native 模式下仍会推送 activeBlock（光标移动），这里必须再判一次
    const mode = this.readMode();
    if (mode !== 'floating') {
      this.mode = mode;
      this.hide();
      return;
    }
    this.mode = 'floating';
    const changed = this.state.blockId !== block.ownerKey;
    const wasVisible = this.state.visible;
    this.state = bindFloatingBlock(this.state, block.ownerKey);
    if (!this.state.visible) {
      // 本次停留内用户已关闭该块：保持移出 DOM；离开后由 onBlockLeave 清除抑制
      this.view.hide();
      return;
    }
    // 重新挂载或切换块都视为新的停留：默认重新适应窗口
    this.view.show(block, this.state.position, {
      size: this.state.size,
      resetFit: !wasVisible || changed,
    });
  }

  /** 光标重新进入块：即使快照未变也强制显示，并清除本次停留内的关闭抑制 */
  onBlockEnter(block: FloatingBlockRef): void {
    if (this.destroyed) return;
    const mode = this.readMode();
    if (mode !== 'floating') {
      this.mode = mode;
      this.hide();
      return;
    }
    this.mode = 'floating';
    this.state = enterFloating(this.state, block.ownerKey);
    this.view.show(block, this.state.position, { size: this.state.size, resetFit: true });
  }

  /** 光标离开块：清除关闭抑制并隐藏浮窗；重新进入由 onBlockEnter 再次显示 */
  onBlockLeave(blockId: string): void {
    if (this.destroyed) return;
    this.state = leaveFloating(this.state, blockId);
    this.view.hide();
  }

  /** 模式切到 native / 外部要求隐藏：立即移出 DOM，但保留位置供切回时恢复 */
  hide(): void {
    this.state = hideFloating(this.state);
    this.view.hide();
  }

  setPreviewMode(mode: PreviewMode): void {
    const changed = mode !== this.mode;
    this.mode = mode;
    if (mode === 'native') {
      this.hide();
      return;
    }
    // 切回浮窗模式：即使 processor 因引用未变而不推送，也主动求值一次光标块
    if (changed) this.resync();
  }

  refresh(): void {
    if (this.destroyed) return;
    const mode = this.readMode();
    if (mode !== this.mode) {
      this.setPreviewMode(mode);
      return;
    }
    if (mode === 'floating') this.resync();
  }

  syncMode(): void {
    if (this.destroyed) return;
    const mode = this.readMode();
    if (mode !== this.mode) this.setPreviewMode(mode);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.view.destroy();
    this.state = createFloatingState();
  }

  private close(): void {
    this.state = closeFloating(this.state);
    this.view.hide();
  }

  private resync(): void {
    try {
      this.runtime.syncActiveBlock();
    } catch {
      // processor 尚未装配：忽略即可，等待下一次推送
    }
    const active = this.runtime.getActiveBlock();
    if (active) this.bindTo(active);
  }

  private readMode(): PreviewMode {
    try {
      return this.runtime.getPreviewMode();
    } catch {
      return this.mode;
    }
  }

  private openInViewer(block: FloatingBlockRef): void {
    if (!block.svg) return;
    this.runtime.openViewer(block.svg, { title: block.title, ownerKey: block.ownerKey });
  }
}

// ---------------------------------------------------------------------------
// 注册
// ---------------------------------------------------------------------------

/**
 * 注册浮窗（挂 document.body 的单实例）。
 * 可重复调用；第二次返回同一控制器，避免出现两个浮层。
 */
/** 当前聚焦窗口的 document；非 Obsidian 环境（测试）退回主窗口 */
function resolveActiveDocument(): Document {
  if (typeof activeDocument !== 'undefined' && activeDocument) return activeDocument;
  return window.document;
}

export function registerFloating(plugin: Plugin, deps: FloatingDeps = {}): FloatingController {
  if (activeController) return activeController;

  // popout 中浮窗应挂到用户正在操作的窗口；缺失 activeDocument 时退回主窗口
  const doc = deps.doc ?? resolveActiveDocument();
  const win = deps.win ?? doc.defaultView ?? window;
  const runtime: FloatingRuntime = {
    doc,
    win,
    // 未注入时按默认浮窗模式处理；组合根始终注入真实读取器，UI 不再探测宿主字段。
    getPreviewMode: deps.getPreviewMode ?? (() => 'floating'),
    getActiveBlock: deps.getActiveBlock ?? getActiveBlock,
    subscribeActiveBlock: deps.subscribeActiveBlock ?? onActiveBlockChange,
    syncActiveBlock: deps.syncActiveBlock ?? syncActivePlantumlBlock,
    openViewer: deps.openViewer ?? ((svg, input) => openViewer(svg, input)),
  };

  const controller = new FloatingPreview(runtime);
  const unsubscribe = runtime.subscribeActiveBlock((block) => {
    if (block) controller.bindTo(block);
  });
  const unsubscribeMode = deps.onPreviewModeChange
    ? deps.onPreviewModeChange((mode) => controller.setPreviewMode(mode))
    : () => {};

  // 组合根尚未广播设置时用 DOM/叶子事件兜底：设置下拉的 change 即时切换模式，
  // 关闭设置页回到笔记时再求值一次当前光标块。
  if (!deps.onPreviewModeChange) {
    const onDocumentChange = (): void => {
      // 冒泡阶段再延后一个微任务：等组合根先写入 plantumlSettings 快照
      void Promise.resolve().then(() => controller.syncMode());
    };
    doc.addEventListener('change', onDocumentChange);
    plugin.register(() => doc.removeEventListener('change', onDocumentChange));
    plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', () => controller.refresh()));
    plugin.registerEvent(plugin.app.workspace.on('layout-change', () => controller.refresh()));
  }

  plugin.register(() => {
    unsubscribe();
    unsubscribeMode();
    controller.destroy();
    if (activeController === controller) activeController = null;
  });

  activeController = controller;
  controller.refresh();
  return controller;
}

