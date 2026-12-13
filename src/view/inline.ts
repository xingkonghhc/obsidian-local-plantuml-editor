/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现内联渲染视图：稳定 DOM 结构、只替换图片节点、渲染中保留旧图并在原位显示错误。
 */

import { isLargeSource, type BlockSnapshot } from './state';
import { errorSummaryText, renderErrorSource } from './error-highlight';

/** 内联视图依赖；事件监听只在构造时绑定一次，不受状态更新影响 */
export interface InlineViewOptions {
  /** Obsidian 交给代码块处理器的容器；直接作为根节点，不替换 */
  container: HTMLElement;
  /** 稳定块标识，写入 data-plantuml-block-id */
  ownerKey: string;
  /** 图表标题（用于 img alt 与错误提示） */
  title: string;
  /** 双击图片：交给已注册的查看器 */
  onOpenViewer?: (svg: string) => void;
  /** 右键：交给已注册的导出菜单；未注入时保留系统默认行为 */
  onContextMenu?: (event: MouseEvent, svg: string | null) => void;
  /**
   * 旧调用方兼容字段：视图不再因点击/聚焦自行激活。
   * 浮窗显隐统一由 processor 按「源码编辑且光标在块内」判断（阅读/预览点击不弹窗）。
   */
  onActivate?: () => void;
  /** 错误卡「重试」按钮 */
  onRetry?: () => void;
}

/** 展示态与内部阶段的映射结果，仅用于测试与 data 属性 */
type DisplayState = 'empty' | 'pending' | 'rendering' | 'ready' | 'stale' | 'error';

/**
 * 容器当前所属视图。
 * 宿主可能先创建新 child 再卸载旧 child；旧视图晚到的 destroy 只能解绑自己，
 * 不得清空新视图已经写入的节点与属性。
 */
const containerOwners = new WeakMap<HTMLElement, InlineView>();

/**
 * 内联图视图。
 *
 * 构造时一次性建立容器、图片、进度条、角标与错误卡；后续 `render()` 只改文本/属性/`img.src`，
 * 不重建根节点，也不覆盖非本视图的兄弟节点，保证事件监听与布局稳定。
 */
export class InlineView {
  /** 根节点；始终是 Obsidian 传入的容器 */
  readonly el: HTMLElement;

  private readonly options: InlineViewOptions;
  private readonly imageEl: HTMLImageElement;
  private readonly hintEl: HTMLElement;
  private readonly progressEl: HTMLElement;
  private readonly badgeEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly errorTitleEl: HTMLElement;
  private readonly errorMessageEl: HTMLElement;
  private readonly errorDetailEl: HTMLElement;
  private readonly errorSourceEl: HTMLPreElement;
  private readonly errorActionsEl: HTMLElement;
  private readonly retryButton: HTMLButtonElement;

  private readonly bindings: Array<{ target: HTMLElement; type: string; handler: EventListener }> = [];

  private svg: string | null = null;
  private imageUrl: string | null = null;
  private destroyed = false;

  constructor(options: InlineViewOptions) {
    this.options = options;
    this.el = options.container;
    this.el.replaceChildren();
    containerOwners.set(this.el, this);
    this.el.classList.add('plantuml-render');
    this.el.dataset.plantumlBlockId = options.ownerKey;
    this.el.tabIndex = -1;

    this.imageEl = document.createElement('img');
    this.imageEl.className = 'plantuml-render-image';
    this.imageEl.alt = options.title;
    this.imageEl.draggable = false;
    this.imageEl.hidden = true;
    this.imageEl.style.maxWidth = '100%';
    this.imageEl.style.height = 'auto';

    this.hintEl = document.createElement('div');
    this.hintEl.className = 'plantuml-render-hint';
    this.hintEl.hidden = true;

    this.progressEl = document.createElement('div');
    this.progressEl.className = 'plantuml-progress';
    this.progressEl.hidden = true;

    this.badgeEl = document.createElement('span');
    this.badgeEl.className = 'plantuml-render-badge';
    this.badgeEl.hidden = true;

    this.errorEl = document.createElement('div');
    this.errorEl.className = 'plantuml-error';
    this.errorEl.hidden = true;
    this.errorTitleEl = document.createElement('div');
    this.errorTitleEl.className = 'plantuml-error-title';
    this.errorMessageEl = document.createElement('div');
    this.errorMessageEl.className = 'plantuml-error-message';
    this.errorDetailEl = document.createElement('div');
    this.errorDetailEl.className = 'plantuml-error-detail';
    this.errorDetailEl.hidden = true;
    this.errorSourceEl = document.createElement('pre');
    this.errorSourceEl.className = 'plantuml-error-source';
    this.errorSourceEl.hidden = true;
    this.errorActionsEl = document.createElement('div');
    this.errorActionsEl.className = 'plantuml-error-actions';
    this.retryButton = document.createElement('button');
    this.retryButton.type = 'button';
    this.retryButton.textContent = '重试';
    this.retryButton.hidden = options.onRetry === undefined;
    this.bind(this.retryButton, 'click', (event) => {
      event.preventDefault();
      this.options.onRetry?.();
    });
    this.errorActionsEl.appendChild(this.retryButton);
    // 固定结构：标题 → 源码面板 → 原因 → 诊断回退 → 操作，运行时只切换可见性
    this.errorEl.append(
      this.errorTitleEl,
      this.errorSourceEl,
      this.errorMessageEl,
      this.errorDetailEl,
      this.errorActionsEl,
    );

    this.el.append(this.imageEl, this.hintEl, this.progressEl, this.badgeEl, this.errorEl);

    // 点击/聚焦不再激活浮窗：只有真正进入源码编辑态时由 runtime 决定显示
    this.bind(this.el, 'dblclick', () => {
      if (this.svg) this.options.onOpenViewer?.(this.svg);
    });
    this.bind(this.el, 'contextmenu', (event) => {
      this.options.onContextMenu?.(event, this.svg);
    });
  }

  /** 当前可导出的 SVG；无图时为 null */
  getSvg(): string | null {
    return this.svg;
  }

  /** 应用最新快照；同一 SVG 不重复创建 Blob URL，避免闪烁 */
  render(snapshot: BlockSnapshot): void {
    if (this.destroyed) return;

    const large = isLargeSource(snapshot.source);
    const state = this.displayState(snapshot);

    this.el.dataset.plantumlBlockId = snapshot.ownerKey;
    this.el.dataset.plantumlState = state;
    this.el.setAttribute('aria-busy', state === 'rendering' || state === 'stale' ? 'true' : 'false');
    this.applyStateClasses(state);

    // 图片：语法错误时隐藏（改为源码面板）；渲染中/未更新时保留旧图，只有 SVG 内容变化才换 URL
    if (state === 'error') {
      // 错误优先展示源码，不再把上一次成功图叠在下面
      this.imageEl.hidden = true;
    } else if (snapshot.svg) {
      if (snapshot.svg !== this.svg) {
        this.releaseImageUrl();
        this.svg = snapshot.svg;
        this.imageUrl = createSvgUrl(snapshot.svg);
        this.imageEl.src = this.imageUrl;
      }
      this.imageEl.hidden = false;
    } else {
      if (this.svg !== null) {
        // 源码被清空：移除旧图并回收 URL，这是唯一允许清空 src 的场景
        this.releaseImageUrl();
        this.svg = null;
      }
      this.imageEl.hidden = true;
    }

    // 进度条与角标：只叠加，不替换旧图
    this.progressEl.hidden = state !== 'rendering' && state !== 'stale';
    this.badgeEl.hidden = state !== 'stale';
    if (state === 'stale') this.badgeEl.textContent = large ? '大图渲染中…' : '未更新';

    // 错误：整块源码面板，不再把旧图垫在下面
    this.renderError(snapshot);

    // 无图时的提示
    const hint = this.hintFor(snapshot, state, large);
    this.hintEl.hidden = hint === null;
    if (hint !== null) this.hintEl.textContent = hint;
  }

  /** 卸载：解绑事件、回收 Blob URL、移除本视图创建的节点 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const { target, type, handler } of this.bindings) {
      target.removeEventListener(type, handler);
    }
    this.bindings.length = 0;
    this.releaseImageUrl();
    // 容器已被新视图接管：保留新视图的 DOM，避免旧 child 卸载顺序造成整块空白
    if (containerOwners.get(this.el) !== this) return;
    containerOwners.delete(this.el);
    this.el.replaceChildren();
    this.el.classList.remove(
      'plantuml-render',
      'is-empty',
      'is-pending',
      'is-rendering',
      'is-ready',
      'is-stale',
      'is-error',
    );
    delete this.el.dataset.plantumlBlockId;
    delete this.el.dataset.plantumlState;
    this.el.removeAttribute('aria-busy');
    this.el.removeAttribute('tabindex');
  }

  private displayState(snapshot: BlockSnapshot): DisplayState {
    if (snapshot.phase === 'error') return 'error';
    if (snapshot.phase === 'stale') return 'stale';
    if (snapshot.phase === 'rendering') return 'rendering';
    if (snapshot.svg) return 'ready';
    return snapshot.source.trim() ? 'pending' : 'empty';
  }

  private applyStateClasses(state: DisplayState): void {
    this.el.classList.toggle('is-empty', state === 'empty');
    this.el.classList.toggle('is-pending', state === 'pending');
    this.el.classList.toggle('is-rendering', state === 'rendering');
    this.el.classList.toggle('is-ready', state === 'ready');
    this.el.classList.toggle('is-stale', state === 'stale');
    this.el.classList.toggle('is-error', state === 'error');
  }

  private hintFor(snapshot: BlockSnapshot, state: DisplayState, large: boolean): string | null {
    if (state === 'empty') return '此代码块为空';
    if (state === 'rendering' && !snapshot.svg) {
      return large ? '渲染中…（大图，可能需要数秒）' : '渲染中…';
    }
    if (state === 'pending') return '等待渲染…';
    return null;
  }

  private renderError(snapshot: BlockSnapshot): void {
    const error = snapshot.error;
    if (snapshot.phase !== 'error' || !error) {
      this.errorEl.hidden = true;
      this.errorSourceEl.hidden = true;
      this.errorSourceEl.replaceChildren();
      return;
    }

    this.errorEl.hidden = false;
    // 语法错误且有源码时省略标题：源码面板与原因已足够定位
    this.errorTitleEl.hidden = error.kind === 'syntax' && Boolean(snapshot.source.trim());
    this.errorTitleEl.textContent = error.title;
    this.errorMessageEl.textContent = error.message;

    // 源码面板：有源码时展示在上；错误行由共享 helper 标记波浪线类名
    const hasSource = Boolean(snapshot.source.trim());
    if (hasSource) {
      this.errorSourceEl.hidden = false;
      renderErrorSource(document, this.errorSourceEl, snapshot.source, error);
    } else {
      this.errorSourceEl.hidden = true;
      this.errorSourceEl.replaceChildren();
    }

    // 诊断摘要只在无源码时回退显示，避免重复「第 N 行 + 片段」
    const summary = hasSource ? '' : errorSummaryText(error);
    this.errorDetailEl.hidden = summary === '';
    this.errorDetailEl.textContent = summary;

    const wantsRetry = error.actions?.includes('retry') ?? true;
    this.errorActionsEl.hidden = !wantsRetry || this.options.onRetry === undefined;
  }

  /** 手工登记监听器：不依赖 AbortSignal，便于 jsdom 集成测试与跨 realm 环境 */
  private bind<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
  ): void {
    target.addEventListener(type, handler);
    this.bindings.push({ target, type, handler: handler as EventListener });
  }

  private releaseImageUrl(): void {
    if (this.imageUrl) {
      releaseSvgUrl(this.imageUrl);
      this.imageUrl = null;
    }
    this.imageEl.removeAttribute('src');
  }
}

/** Blob URL 是主路径；缺失 createObjectURL 的环境退化为 data URI */
function createSvgUrl(svg: string): string {
  if (
    typeof URL !== 'undefined'
    && typeof URL.createObjectURL === 'function'
    && typeof Blob === 'function'
  ) {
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
