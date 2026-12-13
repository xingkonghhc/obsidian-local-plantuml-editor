/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现代码块渲染运行时：防抖调度、序号门、在飞请求取消、编辑器点击/聚焦同步与 activeBlock 推送。
 */

import type {
  Editor,
  MarkdownSectionInformation,
  Plugin,
  TAbstractFile,
} from 'obsidian';
import type { FloatingApi, FloatingBlockRef, PreviewMode, Renderer } from '../types';
import { Debouncer, DEFAULT_DEBOUNCE_MS, FLOATING_DEBOUNCE_MS, SYSTEM_TIMERS, type TimerApi } from './debounce';
import { ErrorLineHighlighter } from './error-highlight';
import {
  BlockRegistry,
  applyRenderFailure,
  applyRenderSuccess,
  beginRender,
  countLines,
  createEmptySnapshot,
  findBlockAtLine,
  findPlantumlBlocks,
  toFloatingRef,
  toOwnerKey,
  type BlockSnapshot,
} from './state';
import {
  adoptSvg as adoptResolvedSvg,
  resolveMount as resolveMountSnapshot,
  type MountResolution,
} from './mount-resolution';
import { shouldSchedule, type RenderTrigger } from './trigger-policy';
import {
  FloatingPublisher,
  blockTitle,
  sameFloatingRef,
  type FloatingListener,
} from './floating-bridge';
import {
  EditorChangeThrottle,
  cursorLineFor,
  watchEditor,
  type EditorWatchState,
} from './editor-watch';

export { blockTitle } from './floating-bridge';

/**
 * 代码块处理器依赖；由组合根（main.ts）注入。
 * 未注入 renderer 时处理器只显示“未就绪”占位，不触碰子进程或剪贴板。
 */
export interface ProcessorDeps {
  renderer: Renderer;
  /** 双击图片：交给已注册的查看器（ui/viewer.openViewer） */
  openViewer?: (svg: string, input: { title: string; ownerKey: string }) => void;
  /** 右键：交给已注册的导出菜单（export/menu） */
  openMenu?: (event: MouseEvent, svg: string | null) => void;
  /** 浮窗；processor 单向 bindTo，浮窗不发起渲染 */
  floating?: FloatingApi;
  timers?: TimerApi;
  /** 当前预览模式；floating 时在光标位于块内也持续渲染以驱动浮窗 */
  getPreviewMode?: () => PreviewMode;
}

export type ActiveBlockListener = FloatingListener;

/** 运行时对代码块子视图的最小依赖；具体实现见 processor-block.ts */
export interface RenderedBlock {
  readonly ownerKey: string;
  readonly sourcePath: string;
  renderSnapshot(snapshot: BlockSnapshot): void;
  /** 光标同步；source 为该块在当前文档中的最新源码 */
  syncCursor(line: number, source?: string): void;
}

const EDITOR_THROTTLE_MS = 50;

/** 全局单调序号：所有代码块与保存强制刷新共用，保证不会出现重复 seq */
let seqCounter = 0;
function nextSeq(): number {
  seqCounter += 1;
  return seqCounter;
}

/** 处理器运行时：持有状态注册表、防抖器、在飞请求与 activeBlock；模块级单实例，随插件注册创建、随卸载销毁。 */
export class ProcessorRuntime {
  readonly registry = new BlockRegistry();
  readonly children = new Map<string, Set<RenderedBlock>>();
  deps: ProcessorDeps | null;

  private readonly plugin: Plugin;
  private readonly timers: TimerApi;
  private readonly debouncer: Debouncer;
  private readonly aborts = new Map<string, AbortController>();
  private readonly generations = new Map<string, number>();
  private readonly activeListeners = new Set<ActiveBlockListener>();
  private readonly errorHighlighter = new ErrorLineHighlighter();

  private readonly editorWatch: EditorWatchState = {
    paths: new WeakMap<Editor, string>(),
    watchers: new Map<Editor, () => void>(),
  };
  private readonly publisher: FloatingPublisher;
  private readonly editorChanges: EditorChangeThrottle;

  private activeKey: string | null = null;
  private activeRef: FloatingBlockRef | null = null;
  private activeEditor: Editor | null = null;
  /** 光标当前是否停在活动块内；用于区分「离开/重新进入」边沿，activeKey 保留以继续刷新内容 */
  private insideBlock = false;
  private disposed = false;

  constructor(plugin: Plugin, deps: ProcessorDeps | null) {
    this.plugin = plugin;
    this.deps = deps;
    this.timers = deps?.timers ?? SYSTEM_TIMERS;
    this.debouncer = new Debouncer({ timers: this.timers });
    this.publisher = new FloatingPublisher(
      () => this.deps?.floating,
      this.activeListeners,
    );
    this.editorChanges = new EditorChangeThrottle(
      this.timers,
      EDITOR_THROTTLE_MS,
      (editor, path) => this.syncEditor(editor, path),
    );
  }

  setDeps(deps: ProcessorDeps | null): void {
    this.deps = deps;
  }

  addChild(ownerKey: string, child: RenderedBlock): void {
    let set = this.children.get(ownerKey);
    if (!set) {
      set = new Set();
      this.children.set(ownerKey, set);
    }
    set.add(child);
  }

  removeChild(ownerKey: string, child: RenderedBlock): void {
    const set = this.children.get(ownerKey);
    if (!set) return;
    set.delete(child);
    if (set.size === 0) this.children.delete(ownerKey);
  }

  /**
   * 源码变化：先过触发门禁，允许后才进入 stale/rendering 并在防抖窗口后发出请求。
   * 门禁不通过时直接返回：不改 phase、不 notify、不发请求。
   */
  schedule(
    ownerKey: string,
    sourcePath: string,
    source: string,
    lineStart = 0,
    trigger: RenderTrigger = 'manual',
  ): void {
    if (this.disposed || !this.deps) return;

    const snapshot = this.registry.get(ownerKey) ?? null;
    // 行范围以本次源码为准：空块回填时旧快照的 lineCount 会误判光标在块外
    const cursorInside = this.isCursorInsideBlock(
      sourcePath,
      snapshot?.lineStart ?? lineStart,
      countLines(source),
    );
    if (!shouldSchedule({ trigger, snapshot, source, cursorInside })) {
      // 块外保存：取消挂起防抖并恢复空闲态，避免留下永久 stale
      if (trigger === 'save' && !cursorInside) this.cancelPendingRender(ownerKey);
      return;
    }

    const base = this.registry.ensure(ownerKey, sourcePath, source, lineStart);
    if (!source.trim()) {
      this.applyEmpty(ownerKey, base, source);
      return;
    }

    this.cancelRequest(ownerKey);
    const next = beginRender(base, source, nextSeq());
    this.registry.set(next);
    this.notify(ownerKey, next);

    this.debouncer.schedule(ownerKey, () => {
      void this.request(ownerKey, sourcePath, source);
    }, this.deps?.getPreviewMode?.() === 'floating' ? FLOATING_DEBOUNCE_MS : DEFAULT_DEBOUNCE_MS);
  }

  refresh(ownerKey: string): void {
    const snapshot = this.registry.get(ownerKey);
    if (!snapshot || this.disposed) return;
    this.debouncer.cancel(ownerKey);
    void this.request(ownerKey, snapshot.sourcePath, snapshot.source);
  }

  refreshAll(): void {
    for (const snapshot of this.registry.list()) this.refresh(snapshot.ownerKey);
  }

  /** 挂载：按源码认领/迁移/新建快照，不发起请求；同帧可用 svg 由调用方 render */
  resolveMount(
    ownerKey: string,
    sourcePath: string,
    source: string,
    lineStart: number,
  ): MountResolution {
    return resolveMountSnapshot(this.registry, {
      ownerKey,
      sourcePath,
      blockSource: source,
      lineStart,
      isBusy: (key) => this.isKeyBusy(key),
    });
  }

  /** 采纳 peek 命中的 SVG（写 svgSource 并进入 idle）；未命中不改状态 */
  adoptSvg(resolution: MountResolution, svg: string | null): BlockSnapshot {
    return adoptResolvedSvg(this.registry, resolution, svg, resolution.snapshot.source);
  }

  isCursorInsideBlock(sourcePath: string, lineStart: number, lineCount: number): boolean {
    const line = cursorLineFor(this.plugin, sourcePath);
    return line !== null && line >= lineStart && line <= lineStart + lineCount + 1;
  }

  handleFileModified(file: TAbstractFile): void {
    if (this.disposed || !this.deps) return;
    for (const snapshot of this.registry.list()) {
      if (snapshot.sourcePath !== file.path) continue;
      if (!this.isCursorInsideBlock(snapshot.sourcePath, snapshot.lineStart, snapshot.lineCount)) {
        this.cancelPendingRender(snapshot.ownerKey);
        continue;
      }
      if (this.debouncer.hasPending(snapshot.ownerKey)) {
        this.debouncer.flush(snapshot.ownerKey);
        continue;
      }
      this.schedule(snapshot.ownerKey, snapshot.sourcePath, snapshot.source, snapshot.lineStart, 'save');
    }
  }

  handleEditorChange(editor: Editor, path: string | undefined): void {
    if (this.disposed || !path) return;
    this.editorChanges.push(editor, path);
  }

  activate(ownerKey: string): void {
    const snapshot = this.registry.get(ownerKey);
    if (!snapshot) return;
    this.activeKey = ownerKey;
    this.setActive(toFloatingRef(snapshot, blockTitle(snapshot.sourcePath, snapshot.lineStart)));
  }

  getActive(): FloatingBlockRef | null {
    return this.activeRef;
  }
  syncActiveBlockFromEditor(): void {
    const info = this.plugin.app.workspace.activeEditor;
    if (info?.editor && info.file?.path) this.syncEditor(info.editor, info.file.path);
  }

  subscribe(listener: ActiveBlockListener): () => void {
    this.activeListeners.add(listener);
    return () => this.activeListeners.delete(listener);
  }

  isCursorInside(sourcePath: string, section: MarkdownSectionInformation | null): boolean {
    if (!section) return false;
    const line = cursorLineFor(this.plugin, sourcePath);
    return line !== null && line >= section.lineStart && line <= section.lineEnd;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.debouncer.dispose();
    this.editorChanges.dispose();
    for (const off of this.editorWatch.watchers.values()) off();
    this.editorWatch.watchers.clear();
    for (const controller of this.aborts.values()) controller.abort();
    this.aborts.clear();
    this.generations.clear();
    this.children.clear();
    this.activeListeners.clear();
    this.registry.clear();
    this.activeKey = null;
    this.activeRef = null;
    this.insideBlock = false;
    this.activeEditor = null;
    this.errorHighlighter.clear();
    this.deps = null;
  }

  private async request(ownerKey: string, sourcePath: string, source: string): Promise<void> {
    const deps = this.deps;
    if (this.disposed || !deps) return;

    // 不重新 ensure(lineStart=0)：避免把非首行块的行号校正回 0
    const base = this.registry.get(ownerKey) ?? this.registry.ensure(ownerKey, sourcePath, source);
    if (!source.trim()) {
      this.applyEmpty(ownerKey, base, source);
      return;
    }

    this.cancelRequest(ownerKey);
    const seq = nextSeq();
    const controller = new AbortController();
    this.aborts.set(ownerKey, controller);
    const generation = this.generations.get(ownerKey) ?? 0;

    const started = this.registry.update(ownerKey, (prev) => beginRender(prev, source, seq)) ?? base;
    this.registry.set(started);
    this.notify(ownerKey, started);

    const result = await deps.renderer.render(
      { source, format: 'svg', ownerKey, seq },
      { signal: controller.signal },
    );

    // 被更新输入/卸载取代：结果丢弃（renderer 侧也会 resolve 为 cancelled）
    if (this.disposed) return;
    if ((this.generations.get(ownerKey) ?? 0) !== generation) return;
    if (this.aborts.get(ownerKey) === controller) this.aborts.delete(ownerKey);
    if (result.status === 'cancelled') return;

    const current = this.registry.get(ownerKey);
    if (!current) return;
    const next = result.status === 'ok'
      ? applyRenderSuccess(current, result, source)
      : applyRenderFailure(current, result.error, result.seq);
    if (next === current) return; // 过期或重复结果：序号门直接丢弃

    this.registry.set(next);
    this.notify(ownerKey, next);
  }

  /** 取消防抖且无在飞请求时恢复空闲态；块外保存不得留下永久 stale/rendering */
  private cancelPendingRender(ownerKey: string): void {
    this.debouncer.cancel(ownerKey);
    if (this.aborts.has(ownerKey)) return;
    const previous = this.registry.get(ownerKey);
    if (!previous || (previous.phase !== 'stale' && previous.phase !== 'rendering')) return;
    // 有旧图时回退到图对应的源码，确保再次进入能按「源码变化」重新调度
    const source = previous.svgSource ?? previous.source;
    const next: BlockSnapshot = { ...previous, source, lineCount: countLines(source), phase: 'idle' };
    this.registry.set(next);
    this.notify(ownerKey, next);
  }

  private applyEmpty(ownerKey: string, base: BlockSnapshot, source: string): void {
    this.debouncer.cancel(ownerKey);
    this.cancelRequest(ownerKey);
    const next = createEmptySnapshot(base, source, nextSeq());
    this.registry.set(next);
    this.notify(ownerKey, next);
  }

  /** 中止在飞请求并推进代次；迟到的 Promise 结果不会再上屏 */
  private cancelRequest(ownerKey: string): void {
    this.generations.set(ownerKey, (this.generations.get(ownerKey) ?? 0) + 1);
    const controller = this.aborts.get(ownerKey);
    if (!controller) return;
    this.aborts.delete(ownerKey);
    controller.abort();
  }

  private notify(ownerKey: string, snapshot: BlockSnapshot): void {
    const set = this.children.get(ownerKey);
    if (set) for (const child of set) child.renderSnapshot(snapshot);
    this.refreshActive(ownerKey);
  }

  private refreshActive(ownerKey: string): void {
    if (this.activeKey !== ownerKey) return;
    // 光标已离开：保留快照供重新进入时恢复，但不再推给浮窗，避免迟到的渲染结果把它重新拉起
    if (!this.insideBlock) return;
    const snapshot = this.registry.get(ownerKey);
    if (!snapshot) return;
    this.setActive(toFloatingRef(snapshot, blockTitle(snapshot.sourcePath, snapshot.lineStart)));
    this.syncErrorHighlight(snapshot);
  }

  private setActive(ref: FloatingBlockRef): void {
    if (sameFloatingRef(this.activeRef, ref)) return;
    this.activeRef = ref;
    this.activeKey = ref.ownerKey;
    this.publisher.push(ref, false);
    this.publisher.notify(ref);
  }

  private enterActive(ref: FloatingBlockRef): void {
    this.activeRef = ref;
    this.activeKey = ref.ownerKey;
    this.insideBlock = true;
    this.publisher.push(ref, true);
    this.publisher.notify(ref);
  }

  /** 光标离开块：清除关闭抑制与错误行高亮，并通知浮窗隐藏；重新进入会再次显示 */
  private leaveActive(): void {
    this.errorHighlighter.clear();
    // 清空对外活动块：浮窗 resync 时不会把已关闭的块重新绑回
    this.activeRef = null;
    if (!this.insideBlock) return;
    this.insideBlock = false;
    const floating: FloatingApi | undefined = this.deps?.floating;
    if (!this.activeKey || !floating?.onBlockLeave) return;
    try {
      floating.onBlockLeave(this.activeKey);
    } catch {
      // 浮窗异常不得影响内联渲染
    }
  }

  private syncErrorHighlight(snapshot: BlockSnapshot | null): void {
    if (!this.insideBlock || !this.activeEditor || !snapshot) {
      this.errorHighlighter.clear();
      return;
    }
    this.errorHighlighter.show(this.activeEditor, snapshot);
  }

  private syncEditor(editor: Editor, path: string): void {
    this.activeEditor = editor;
    watchEditor(this.editorWatch, editor, path, () => {
      this.handleEditorChange(editor, this.editorWatch.paths.get(editor));
    });
    const text = editor.getValue();
    const line = editor.getCursor().line;

    const blocks = /plantuml|puml/i.test(text) ? findPlantumlBlocks(text) : [];
    // 子视图只做光标/源码书签；是否渲染由下面的 edit 触发统一判定
    const sourceByKey = new Map<string, string>();
    for (const block of blocks) sourceByKey.set(toOwnerKey(path, block.startLine), block.source);
    for (const child of this.childrenForPath(path)) {
      child.syncCursor(line, sourceByKey.get(child.ownerKey));
    }
    if (blocks.length === 0) {
      this.leaveActive();
      return;
    }

    const hit = findBlockAtLine(blocks, line);
    if (!hit) {
      this.leaveActive();
      return;
    }

    const ownerKey = toOwnerKey(path, hit.startLine);
    // 该块仍有内联子视图：说明处于渲染态（非源码编辑），点击/停留都不应弹出浮窗
    if ((this.children.get(ownerKey)?.size ?? 0) > 0) {
      this.leaveActive();
      return;
    }
    // 块 A → 块 B 直接跳转时也要先发出 A 的离开信号（隐藏 A）再显示 B
    if (this.insideBlock && this.activeKey !== ownerKey) this.leaveActive();
    const entered = !this.insideBlock || this.activeKey !== ownerKey;
    if (!hit.source.trim()) { // 整段删空：作废在飞请求与旧快照，直接以空状态推进浮窗
      this.applyEmpty(ownerKey, this.registry.ensure(ownerKey, path, hit.source, hit.startLine), '');
    }
    const snapshot = this.registry.get(ownerKey);
    const ref: FloatingBlockRef = snapshot
      ? toFloatingRef(snapshot, blockTitle(path, snapshot.lineStart))
      : {
        ownerKey, sourcePath: path, svg: null, source: hit.source,
        title: blockTitle(path, hit.startLine), state: hit.source.trim() ? 'rendering' : 'empty',
      };
    if (entered) this.enterActive(ref);
    else this.setActive(ref);
    this.syncErrorHighlight(snapshot ?? null);

    // 源码变化，或上一次块外保存取消了首渲（idle 且无图）时才走 edit 触发
    const needsRender = !snapshot || snapshot.source !== hit.source
      || (snapshot.svg === null && snapshot.phase === 'idle');
    if (hit.source.trim() && needsRender) {
      this.schedule(ownerKey, path, hit.source, hit.startLine, 'edit');
    }
  }

  /** 键是否仍有子视图、防抖或在飞请求；迁移快照时避免抢占 */
  private isKeyBusy(ownerKey: string): boolean {
    return (this.children.get(ownerKey)?.size ?? 0) > 0
      || this.debouncer.hasPending(ownerKey)
      || this.aborts.has(ownerKey);
  }

  private childrenForPath(path: string): RenderedBlock[] {
    const result: RenderedBlock[] = [];
    for (const set of this.children.values()) {
      for (const child of set) if (child.sourcePath === path) result.push(child);
    }
    return result;
  }
}
