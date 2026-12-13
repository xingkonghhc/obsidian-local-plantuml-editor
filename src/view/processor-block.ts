/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现单个代码块的 MarkdownRenderChild 与 plantuml/puml 共用处理器工厂。
 */

import { MarkdownRenderChild } from 'obsidian';
import type { MarkdownPostProcessorContext, MarkdownSectionInformation } from 'obsidian';
import { openDiagramMenu } from '../export/menu';
import { openViewer } from '../ui/viewer';
import { InlineView } from './inline';
import {
  ProcessorRuntime,
  blockTitle,
  type RenderedBlock,
} from './processor-runtime';
import { toOwnerKey, type BlockSnapshot } from './state';

const LIVE_PREVIEW_SELECTOR = '.markdown-source-view, .cm-editor';

/** 单个代码块的 MarkdownRenderChild：负责视图生命周期，不直接调用 renderer */
class PlantumlBlockChild extends MarkdownRenderChild implements RenderedBlock {
  readonly ownerKey: string;
  readonly sourcePath: string;

  private readonly runtime: ProcessorRuntime;
  private readonly section: MarkdownSectionInformation | null;
  private readonly livePreview: boolean;
  private readonly lineStart: number;
  private readonly source: string;

  private view: InlineView | null = null;
  private cursorInside = false;
  private disposed = false;

  constructor(
    runtime: ProcessorRuntime,
    source: string,
    containerEl: HTMLElement,
    sourcePath: string,
    section: MarkdownSectionInformation | null,
    ownerKey: string,
    livePreview: boolean,
  ) {
    super(containerEl);
    this.runtime = runtime;
    this.source = source;
    this.sourcePath = sourcePath;
    this.section = section;
    this.ownerKey = ownerKey;
    this.livePreview = livePreview;
    this.lineStart = section?.lineStart ?? 0;
  }

  override onload(): void {
    if (this.disposed) return;
    const deps = this.runtime.deps;
    if (!deps) {
      renderUnavailable(this.containerEl);
      return;
    }

    const snapshot = this.runtime.registry.ensure(
      this.ownerKey,
      this.sourcePath,
      this.source,
      this.lineStart,
    );
    const title = blockTitle(this.sourcePath, this.lineStart);
    this.view = new InlineView({
      container: this.containerEl,
      ownerKey: this.ownerKey,
      title,
      onOpenViewer: (svg) => {
        const input = { title, ownerKey: this.ownerKey };
        // 已注册查看器优先；未注入时回落到 ui/viewer 的单实例门面
        if (deps.openViewer) deps.openViewer(svg, input);
        else openViewer(svg, input);
      },
      onContextMenu: (event, svg) => {
        // 右键只负责复制菜单，不激活浮窗（阅读/预览下右键已渲染图不弹窗）
        if (deps.openMenu) deps.openMenu(event, svg);
        else openDiagramMenu(event, svg);
      },
      onRetry: () => this.runtime.refresh(this.ownerKey),
    });
    this.view.render(snapshot);
    this.runtime.addChild(this.ownerKey, this);

    // 挂载阶段不激活浮窗：块处于渲染态，仅记录光标位置并照常调度内联渲染
    this.cursorInside = this.livePreview
      && this.runtime.isCursorInside(this.sourcePath, this.section);
    this.runtime.schedule(this.ownerKey, this.sourcePath, this.source, this.lineStart);
  }

  override onunload(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.runtime.removeChild(this.ownerKey, this);
    this.view?.destroy();
    this.view = null;
  }

  /** 由 runtime 推送状态；只更新本视图，不重建容器 */
  renderSnapshot(snapshot: BlockSnapshot): void {
    if (this.disposed) return;
    this.view?.render(snapshot);
  }

  /** 光标进入/离开块；离开时补发一次渲染（当 Obsidian 未重建 child 时） */
  syncCursor(line: number): void {
    if (this.disposed || !this.section) return;
    const inside = line >= this.section.lineStart && line <= this.section.lineEnd;
    if (inside === this.cursorInside) return;
    this.cursorInside = inside;
    if (!inside) {
      this.runtime.schedule(this.ownerKey, this.sourcePath, this.source, this.lineStart);
    }
  }
}

/** plantuml 与 puml 共用的 handler 工厂 */
export function createCodeBlockHandler(
  runtime: ProcessorRuntime,
): (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void {
  return (source, el, ctx) => {
    if (!runtime.deps) {
      renderUnavailable(el);
      return;
    }

    const section = readSectionInfo(ctx, el);
    const ownerKey = section
      ? toOwnerKey(ctx.sourcePath, section.lineStart)
      : toOwnerKey(ctx.sourcePath, 0, runtime.nextFallbackIndex());

    ctx.addChild(new PlantumlBlockChild(
      runtime,
      source,
      el,
      ctx.sourcePath,
      section,
      ownerKey,
      isLivePreviewContainer(el),
    ));
  };
}

function readSectionInfo(
  ctx: MarkdownPostProcessorContext,
  el: HTMLElement,
): MarkdownSectionInformation | null {
  try {
    return ctx.getSectionInfo(el);
  } catch {
    return null;
  }
}

function isLivePreviewContainer(el: HTMLElement): boolean {
  return typeof el.closest === 'function' && el.closest(LIVE_PREVIEW_SELECTOR) !== null;
}

/** 依赖尚未装配时的只读占位；不发起渲染、不抛异常 */
function renderUnavailable(el: HTMLElement): void {
  el.replaceChildren();
  el.classList.add('plantuml-render', 'is-pending');
  const hint = document.createElement('div');
  hint.className = 'plantuml-render-hint';
  hint.textContent = 'PlantUML 渲染服务尚未就绪。';
  el.appendChild(hint);
}
