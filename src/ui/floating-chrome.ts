/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-14
 * @responsibility 创建浮窗 v2 的悬停控件 DOM（拖动条、关闭、工具栏、进度、角标与缩放手柄），并管理一次性控件自介。
 */

import { createButton, createElement, createIconButton } from './floating-dom';
import { createInitialState, formatPercent } from './zoom';

/** 工具栏按钮引用；视图只绑事件，不关心图标实现 */
export interface FloatingToolbarButtons {
  fit: HTMLButtonElement;
  actual: HTMLButtonElement;
  reset: HTMLButtonElement;
  copy: HTMLButtonElement;
  viewer: HTMLButtonElement;
}

/** 浮窗全部浮层节点；正文/画布/图片由视图自己创建 */
export interface FloatingChromeRefs {
  /** 顶部透明拖动条，悬停时显示握把 */
  strip: HTMLElement;
  /** 拖动条中央的 36×4 握把 */
  grip: HTMLElement;
  /** 右上角关闭按钮 */
  close: HTMLButtonElement;
  /** 底部居中工具栏 */
  toolbar: HTMLElement;
  /** 缩放百分比读数 */
  percent: HTMLElement;
  /** 贴顶进度条 */
  progress: HTMLElement;
  /** 左上角忙碌角标 */
  badge: HTMLElement;
  /** 右下角尺寸手柄 */
  resize: HTMLElement;
  buttons: FloatingToolbarButtons;
}

/**
 * 构建四个悬停浮层与两个状态指示器。
 * 全部节点只写类名与无障碍属性，视觉（悬停显隐、主题色）统一交给 styles.css。
 */
export function createFloatingChrome(doc: Document): FloatingChromeRefs {
  const strip = createElement(doc, 'div', 'plantuml-floating-strip plantuml-floating-chrome');
  strip.setAttribute('aria-hidden', 'true');
  const grip = createElement(doc, 'span', 'plantuml-floating-grip');
  grip.setAttribute('aria-hidden', 'true');
  strip.appendChild(grip);

  const close = createIconButton(doc, 'close', '关闭浮窗');
  close.className = 'plantuml-floating-close plantuml-floating-chrome';

  const toolbar = createElement(doc, 'div', 'plantuml-floating-toolbar plantuml-floating-chrome');
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', '预览工具');
  toolbar.hidden = true;

  const fit = createIconButton(doc, 'fit', '适应窗口');
  fit.dataset.action = 'fit';
  // 1:1 用文字比图形更易辨认，保持 28×28 的同一节奏
  const actual = createButton(doc, '1:1', '实际大小（1:1）');
  actual.dataset.action = 'actual';
  actual.title = '实际大小（1:1）';
  const reset = createIconButton(doc, 'reset', '重置缩放');
  reset.dataset.action = 'reset';
  const copy = createIconButton(doc, 'copy', '复制为 PNG 或 SVG');
  copy.dataset.action = 'copy';
  const viewer = createIconButton(doc, 'viewer', '在查看器中打开');
  viewer.dataset.action = 'viewer';

  const divider = createElement(doc, 'span', 'plantuml-floating-divider');
  divider.setAttribute('aria-hidden', 'true');
  const percent = createElement(doc, 'span', 'plantuml-zoom-percent');
  percent.textContent = formatPercent(createInitialState().scale);
  percent.setAttribute('aria-label', '缩放比例');
  toolbar.append(fit, actual, reset, copy, viewer, divider, percent);

  const progress = createElement(doc, 'div', 'plantuml-progress');
  progress.hidden = true;
  progress.setAttribute('aria-hidden', 'true');

  // 角标只是视觉重复：忙碌语义已由根节点 aria-busy 与居中提示表达
  const badge = createElement(doc, 'span', 'plantuml-render-badge');
  badge.hidden = true;
  badge.setAttribute('aria-hidden', 'true');

  const resize = createElement(doc, 'div', 'plantuml-floating-resize plantuml-floating-chrome');
  resize.setAttribute('aria-hidden', 'true');

  return {
    strip,
    grip,
    close,
    toolbar,
    percent,
    progress,
    badge,
    resize,
    buttons: { fit, actual, reset, copy, viewer },
  };
}

/** 自介时长：让用户第一次看到「这里可以拖/可以关」 */
const INTRO_MS = 1200;
/** 减弱动画时缩短自介，但仍保留一次可见机会 */
const INTRO_REDUCED_MS = 800;

/**
 * 控件自介：每次新的停留给悬停浮层一次短暂可见窗口。
 * 只切换根节点类名并由 CSS 过渡，不调用 focus、不改变布局。
 */
export class FloatingChromeIntro {
  private timer: number | null = null;
  private root: HTMLElement | null = null;

  constructor(private readonly win: Window) {}

  /** 开始一次自介；重复调用会先清理上一次计时 */
  start(root: HTMLElement | null): void {
    this.stop();
    if (!root) return;
    this.root = root;
    root.classList.add('is-chrome-intro');
    this.timer = this.win.setTimeout(() => {
      root.classList.remove('is-chrome-intro');
      this.timer = null;
      this.root = null;
    }, this.delay());
  }

  /** 清理计时与类名；隐藏/销毁时必须调用，避免定时器写回已移除节点 */
  stop(): void {
    if (this.timer !== null) {
      this.win.clearTimeout(this.timer);
      this.timer = null;
    }
    this.root?.classList.remove('is-chrome-intro');
    this.root = null;
  }

  private delay(): number {
    try {
      const reduce = typeof this.win.matchMedia === 'function'
        && this.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
      return reduce ? INTRO_REDUCED_MS : INTRO_MS;
    } catch {
      return INTRO_MS;
    }
  }
}
