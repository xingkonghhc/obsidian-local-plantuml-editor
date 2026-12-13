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
  findBlockAtLine,
  findPlantumlBlocks,
  toFloatingRef,
  toOwnerKey,
  type BlockSnapshot,
} from './state';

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
  /** 定时器：防抖与 Live Preview 50ms 节流共用 */
  timers?: TimerApi;
  /** 当前预览模式；floating 时在光标位于块内也持续渲染以驱动浮窗 */
  getPreviewMode?: () => PreviewMode;
}

/** 浮窗/外部订阅 activeBlock 的回调 */
export type ActiveBlockListener = (block: FloatingBlockRef | null) => void;

/** 运行时对代码块子视图的最小依赖；具体实现见 processor-block.ts */
export interface RenderedBlock {
  readonly ownerKey: string;
  readonly sourcePath: string;
  renderSnapshot(snapshot: BlockSnapshot): void;
  syncCursor(line: number): void;
}

const EDITOR_THROTTLE_MS = 50;

/** 已渲染容器：点击这些区域不触发浮窗同步；真正进入源码编辑由 focusin 兜底 */
const RENDERED_CLICK_SELECTOR = '.cm-embed-block, .edit-block-button, .markdown-preview-view';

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
  /** 活动块错误行高亮；编辑器不可用时内部静默降级 */
  private readonly errorHighlighter = new ErrorLineHighlighter();

  /** 编辑器 → 当前文件路径；已挂监听的编辑器 → 卸载函数（每个编辑器只挂一次） */
  private readonly editorPaths = new WeakMap<Editor, string>();
  private readonly editorWatchers = new Map<Editor, () => void>();

  private activeKey: string | null = null;
  private activeRef: FloatingBlockRef | null = null;
  /** 当前活动编辑器；用于把错误行映射到文件并派发 CM6 装饰 */
  private activeEditor: Editor | null = null;
  /** 光标当前是否停在活动块内；用于区分「离开/重新进入」边沿，activeKey 保留以继续刷新内容 */
  private insideBlock = false;
  private editorTimer: unknown = null;
  private pendingEditor: { editor: Editor; path: string } | null = null;
  private fallbackIndex = 0;
  private disposed = false;

  constructor(plugin: Plugin, deps: ProcessorDeps | null) {
    this.plugin = plugin;
    this.deps = deps;
    this.timers = deps?.timers ?? SYSTEM_TIMERS;
    this.debouncer = new Debouncer({ timers: this.timers });
  }

  nextFallbackIndex(): number {
    this.fallbackIndex += 1;
    return this.fallbackIndex;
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

  /** 源码变化：立即进入 stale/rendering，浮窗 500ms / 其他模式 300ms 后发出请求 */
  schedule(ownerKey: string, sourcePath: string, source: string, lineStart = 0): void {
    if (this.disposed || !this.deps) return;

    const base = this.registry.ensure(ownerKey, sourcePath, source, lineStart);
    if (!source.trim()) {
      this.applyEmpty(ownerKey, base, source);
      return;
    }

    // 新输入立即作废旧结果：中止在飞请求并推进 latestSeq
    this.cancelRequest(ownerKey);
    const invalidationSeq = nextSeq();
    const next: BlockSnapshot = {
      ...base,
      source,
      lineCount: countLines(source),
      phase: base.svg ? 'stale' : 'rendering',
      latestSeq: invalidationSeq,
      error: null,
    };
    this.registry.set(next);
    this.notify(ownerKey, next);

    this.debouncer.schedule(ownerKey, () => {
      void this.request(ownerKey, sourcePath, source);
    }, this.deps?.getPreviewMode?.() === 'floating' ? FLOATING_DEBOUNCE_MS : DEFAULT_DEBOUNCE_MS);
  }

  /** 跳过剩余防抖立即渲染（保存强制刷新 / 重试） */
  refresh(ownerKey: string): void {
    const snapshot = this.registry.get(ownerKey);
    if (!snapshot || this.disposed) return;
    this.debouncer.cancel(ownerKey);
    void this.request(ownerKey, snapshot.sourcePath, snapshot.source);
  }

  refreshAll(): void {
    for (const snapshot of this.registry.list()) this.refresh(snapshot.ownerKey);
  }

  /** 保存事件：Ctrl+S 走 debounce.flush；没有挂起任务时强制重发（命中缓存） */
  handleFileModified(file: TAbstractFile): void {
    if (this.disposed || !this.deps) return;
    for (const snapshot of this.registry.list()) {
      if (snapshot.sourcePath !== file.path) continue;
      if (this.debouncer.hasPending(snapshot.ownerKey)) this.debouncer.flush(snapshot.ownerKey);
      else this.refresh(snapshot.ownerKey);
    }
  }

  /** Live Preview：50ms 节流，同步光标位置与浮窗 activeBlock */
  handleEditorChange(editor: Editor, path: string | undefined): void {
    if (this.disposed || !path) return;
    this.pendingEditor = { editor, path };
    if (this.editorTimer !== null) return;

    this.editorTimer = this.timers.setTimeout(() => {
      this.editorTimer = null;
      const pending = this.pendingEditor;
      this.pendingEditor = null;
      if (pending) this.syncEditor(pending.editor, pending.path);
    }, EDITOR_THROTTLE_MS);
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
  /** 模式切换/设置广播后由组合根调用：不依赖下一次光标移动即可刷新 activeBlock */
  syncActiveBlockFromEditor(): void {
    const info = this.plugin.app.workspace.activeEditor;
    if (info?.editor && info.file?.path) this.syncEditor(info.editor, info.file.path);
  }

  subscribe(listener: ActiveBlockListener): () => void {
    this.activeListeners.add(listener);
    return () => this.activeListeners.delete(listener);
  }

  /** 当前活动编辑器是否停留在该块内（只用于 Live Preview 内联抑制） */
  isCursorInside(sourcePath: string, section: MarkdownSectionInformation | null): boolean {
    if (!section) return false;
    const info = this.plugin.app.workspace.activeEditor;
    const editor = info?.editor;
    if (!editor || info?.file?.path !== sourcePath) return false;
    const line = editor.getCursor().line;
    return line >= section.lineStart && line <= section.lineEnd;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.debouncer.dispose();
    if (this.editorTimer !== null) this.timers.clearTimeout(this.editorTimer);
    this.editorTimer = null;
    this.pendingEditor = null;
    for (const off of this.editorWatchers.values()) off();
    this.editorWatchers.clear();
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

    const base = this.registry.ensure(ownerKey, sourcePath, source);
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
      ? applyRenderSuccess(current, result)
      : applyRenderFailure(current, result.error, result.seq);
    if (next === current) return; // 过期或重复结果：序号门直接丢弃

    this.registry.set(next);
    this.notify(ownerKey, next);
  }

  /** 空代码块：清空旧图、作废在飞结果与待执行防抖，不调用 renderer */
  private applyEmpty(ownerKey: string, base: BlockSnapshot, source: string): void {
    this.debouncer.cancel(ownerKey);
    this.cancelRequest(ownerKey);
    const next: BlockSnapshot = {
      ...base,
      source,
      lineCount: 0,
      phase: 'idle',
      svg: null,
      error: null,
      latestSeq: nextSeq(),
    };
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
    this.pushToFloating(ref, false);
    this.notifyListeners(ref);
  }

  /** 重新进入块：绕过快照去重，强制通知浮窗（关闭抑制已在浮窗侧清除） */
  private enterActive(ref: FloatingBlockRef): void {
    this.activeRef = ref;
    this.activeKey = ref.ownerKey;
    this.insideBlock = true;
    this.pushToFloating(ref, true);
    this.notifyListeners(ref);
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

  /** 活动块错误行高亮：只在光标停在该块内时显示，取不到编辑器时静默跳过 */
  private syncErrorHighlight(snapshot: BlockSnapshot | null): void {
    if (!this.insideBlock || !this.activeEditor || !snapshot) {
      this.errorHighlighter.clear();
      return;
    }
    this.errorHighlighter.show(this.activeEditor, snapshot);
  }

  private pushToFloating(ref: FloatingBlockRef, enter: boolean): void {
    const floating: FloatingApi | undefined = this.deps?.floating;
    if (!floating) return;
    try {
      if (enter && floating.onBlockEnter) floating.onBlockEnter(ref);
      else floating.bindTo(ref);
    } catch {
      // 浮窗异常不得影响内联渲染
    }
  }

  private notifyListeners(ref: FloatingBlockRef): void {
    for (const listener of this.activeListeners) {
      try {
        listener(ref);
      } catch {
        // 订阅方异常隔离
      }
    }
  }

  private syncEditor(editor: Editor, path: string): void {
    this.activeEditor = editor;
    this.watchEditor(editor, path);
    const text = editor.getValue();
    if (!/plantuml|puml/i.test(text)) {
      this.leaveActive();
      return;
    }

    const line = editor.getCursor().line;
    for (const child of this.childrenForPath(path)) child.syncCursor(line);

    const blocks = findPlantumlBlocks(text);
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

    // 浮窗模式：光标在块内且源码确实变化时才渲染；单纯移动光标不触发
    const mode = this.deps?.getPreviewMode?.();
    if (mode === 'floating' && hit.source.trim() && (!snapshot || snapshot.source !== hit.source)) {
      this.schedule(ownerKey, path, hit.source, hit.startLine);
    }
  }

  /** 只读旁路监听点击/聚焦：edit-change 不触发时也能立即重算 activeBlock，且只挂一次 */
  private watchEditor(editor: Editor, path: string): void {
    this.editorPaths.set(editor, path);
    if (this.editorWatchers.has(editor)) return;
    const cm = (editor as unknown as { cm?: { contentDOM?: HTMLElement; dom?: HTMLElement } }).cm;
    const target = cm?.contentDOM ?? cm?.dom;
    if (!target) return;
    const notify = (): void => this.handleEditorChange(editor, this.editorPaths.get(editor));
    // 点击已渲染的嵌入块/编辑按钮/阅读视图不触发同步，避免把预览点击当成进入编辑
    const onMouseDown = (event: Event): void => {
      if ((event.target as HTMLElement | null)?.closest?.(RENDERED_CLICK_SELECTOR)) return;
      notify();
    };
    const onFocusIn = (): void => notify();
    target.addEventListener('mousedown', onMouseDown);
    target.addEventListener('focusin', onFocusIn);
    this.editorWatchers.set(editor, () => {
      target.removeEventListener('mousedown', onMouseDown);
      target.removeEventListener('focusin', onFocusIn);
    });
  }

  private childrenForPath(path: string): RenderedBlock[] {
    const result: RenderedBlock[] = [];
    for (const set of this.children.values()) {
      for (const child of set) if (child.sourcePath === path) result.push(child);
    }
    return result;
  }
}

function basename(sourcePath: string): string {
  return sourcePath.replace(/\\/g, '/').split('/').pop() || sourcePath || 'PlantUML';
}

/** 例：'diagram.puml · 第 12 行' */
export function blockTitle(sourcePath: string, lineStart: number): string {
  return `${basename(sourcePath)} · 第 ${lineStart + 1} 行`;
}

function sameFloatingRef(left: FloatingBlockRef | null, right: FloatingBlockRef): boolean {
  if (!left) return false;
  return left.ownerKey === right.ownerKey
    && left.state === right.state
    && left.svg === right.svg
    && left.source === right.source
    && left.title === right.title
    && (left.error?.kind ?? '') === (right.error?.kind ?? '')
    && (left.error?.message ?? '') === (right.error?.message ?? '')
    && (left.error?.line ?? 0) === (right.error?.line ?? 0)
    && (left.error?.detail ?? '') === (right.error?.detail ?? '');
}
