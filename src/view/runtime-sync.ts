/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 承担编辑器同步、光标/保存判定与活动块/浮窗推送，隔离 ProcessorRuntime 的调度与请求职责。
 */

import type { Editor, MarkdownSectionInformation, Plugin, TAbstractFile } from 'obsidian';
import type { FloatingApi, FloatingBlockRef } from '../types';
import { debug } from '../diagnostics/logger';
import type { TimerApi } from './debounce';
import { ErrorLineHighlighter } from './error-highlight';
import {
  countLines,
  findBlockAtLine,
  findPlantumlBlocks,
  hasSvgForSource,
  sameSource,
  toFloatingRef,
  toOwnerKey,
  type BlockRegistry,
  type BlockSnapshot,
  type FencedBlock,
} from './state';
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
import { ownerTag } from './log-tag';
import type { RenderTrigger } from './trigger-policy';

/** 运行时对代码块子视图的最小依赖；具体实现见 processor-block.ts */
export interface RenderedBlock {
  readonly ownerKey: string;
  readonly sourcePath: string;
  renderSnapshot(snapshot: BlockSnapshot): void;
  /** 光标同步；source 为该块在当前文档中的最新源码 */
  syncCursor(line: number, source?: string): void;
}

/** 浮窗/外部订阅 activeBlock 的回调 */
export type ActiveBlockListener = FloatingListener;

/** 编辑器同步侧对运行时的最小依赖；调度与请求仍由 ProcessorRuntime 负责 */
export interface SyncHost {
  readonly plugin: Plugin;
  readonly registry: BlockRegistry;
  readonly children: Map<string, Set<RenderedBlock>>;
  /** 组合门禁：true 时暂停编辑器同步与浮窗推送 */
  isBlocked(): boolean;
  floating(): FloatingApi | undefined;
  /** 键是否仍有子视图、防抖或在飞请求 */
  isKeyBusy(ownerKey: string): boolean;
  /** 取消挂起防抖并恢复空闲态 */
  cancelPending(ownerKey: string): void;
  /** 有挂起防抖时立即执行并返回 true */
  flushPending(ownerKey: string): boolean;
  /** 把编辑器同步延迟到组合结束后执行 */
  deferEditorSync(key: string, task: () => void): void;
  /** 把保存事件延迟到组合结束后执行 */
  deferFileModified(file: TAbstractFile): void;
  /** 统一编辑器变更入口：组合期间由运行时延迟，否则进入节流器 */
  handleEditorChange(editor: Editor, path: string): void;
  schedule(
    ownerKey: string,
    sourcePath: string,
    source: string,
    lineStart: number,
    trigger: RenderTrigger,
  ): void;
  applyEmpty(ownerKey: string, base: BlockSnapshot, source: string): void;
}

/**
 * 编辑器同步与活动块推送。组合期间不执行任何 DOM 写入：
 * 编辑器同步与保存事件被延迟，浮窗推送由 ProcessorRuntime 统一门禁。
 */
export class RuntimeSync {
  private readonly host: SyncHost;
  private readonly errorHighlighter = new ErrorLineHighlighter();
  private readonly activeListeners = new Set<ActiveBlockListener>();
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

  constructor(host: SyncHost, timers: TimerApi, throttleMs: number) {
    this.host = host;
    this.publisher = new FloatingPublisher(() => this.host.floating(), this.activeListeners);
    this.editorChanges = new EditorChangeThrottle(
      timers,
      throttleMs,
      (editor, path) => this.syncEditor(editor, path),
    );
  }

  /** 编辑器变更先进入节流器，避免每次击键都全文扫描 */
  pushEditorChange(editor: Editor, path: string): void {
    if (this.disposed) return;
    this.editorChanges.push(editor, path);
  }

  isCursorInsideBlock(sourcePath: string, lineStart: number, lineCount: number): boolean {
    const line = cursorLineFor(this.host.plugin, sourcePath);
    return line !== null && line >= lineStart && line <= lineStart + lineCount + 1;
  }

  isCursorInside(sourcePath: string, section: MarkdownSectionInformation | null): boolean {
    if (!section) return false;
    const line = cursorLineFor(this.host.plugin, sourcePath);
    return line !== null && line >= section.lineStart && line <= section.lineEnd;
  }

  activate(ownerKey: string): void {
    const snapshot = this.host.registry.get(ownerKey);
    if (!snapshot) return;
    this.activeKey = ownerKey;
    this.setActive(toFloatingRef(snapshot, blockTitle(snapshot.sourcePath, snapshot.lineStart)));
  }

  getActive(): FloatingBlockRef | null {
    return this.activeRef;
  }

  subscribe(listener: ActiveBlockListener): () => void {
    this.activeListeners.add(listener);
    return () => this.activeListeners.delete(listener);
  }

  /** 把注册表最新快照推给子视图与浮窗；组合期间的调用由 ProcessorRuntime 拦截 */
  notify(ownerKey: string): void {
    const latest = this.host.registry.get(ownerKey);
    if (!latest) return;
    const set = this.host.children.get(ownerKey);
    if (set) for (const child of set) child.renderSnapshot(latest);
    this.refreshActive(ownerKey);
  }

  /**
   * 自动保存：组合期间整体延迟。
   * 光标判定使用编辑器里当前块的源码/行号，块上方插入行导致旧键行号陈旧时也不会误判为块内。
   */
  handleFileModified(file: TAbstractFile): void {
    if (this.disposed) return;
    if (this.host.isBlocked()) {
      this.host.deferFileModified(file);
      return;
    }

    const blocks = this.currentBlocks(file.path);
    for (const snapshot of this.host.registry.list()) {
      if (snapshot.sourcePath !== file.path) continue;
      // 历史孤儿快照不参与保存判定
      if (!this.host.isKeyBusy(snapshot.ownerKey)) continue;

      const current = this.currentBlock(blocks, snapshot);
      if (current
        && sameSource(snapshot.source, current.source)
        && hasSvgForSource(snapshot, current.source)) {
        // 当前源码已出图：保存不得触发渲染，只清理可能残留的挂起任务
        this.host.cancelPending(snapshot.ownerKey);
        continue;
      }

      const lineStart = current?.startLine ?? snapshot.lineStart;
      const source = current?.source ?? snapshot.source;
      if (!this.isCursorInsideBlock(file.path, lineStart, countLines(source))) {
        this.host.cancelPending(snapshot.ownerKey);
        continue;
      }
      // 保存语义：已在防抖窗口内时立即 flush，而不是重新排队
      if (this.host.flushPending(snapshot.ownerKey)) continue;
      this.host.schedule(snapshot.ownerKey, file.path, source, lineStart, 'save');
    }
  }

  /** 预览模式切换、active-leaf-change 等外部入口；组合期间只入队 */
  syncActiveBlockFromEditor(): void {
    if (this.disposed) return;
    if (this.host.isBlocked()) {
      this.host.deferEditorSync('active', () => this.syncActiveBlockFromEditor());
      return;
    }
    const info = this.host.plugin.app.workspace.activeEditor;
    if (info?.editor && info.file?.path) this.syncEditor(info.editor, info.file.path);
  }

  /** flush 队列里的编辑器同步入口 */
  syncEditorNow(editor: Editor, path: string): void {
    if (this.disposed) return;
    if (this.host.isBlocked()) {
      this.host.deferEditorSync(path, () => this.syncEditorNow(editor, path));
      return;
    }
    this.syncEditor(editor, path);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.editorChanges.dispose();
    for (const off of this.editorWatch.watchers.values()) off();
    this.editorWatch.watchers.clear();
    this.errorHighlighter.clear();
    this.activeListeners.clear();
    this.activeKey = null;
    this.activeRef = null;
    this.insideBlock = false;
    this.activeEditor = null;
  }

  /** 读取当前活动编辑器中的 plantuml 块；文件不在活动编辑器时返回 null */
  private currentBlocks(path: string): FencedBlock[] | null {
    const info = this.host.plugin.app.workspace.activeEditor;
    if (!info?.editor || info.file?.path !== path) return null;
    const text = info.editor.getValue();
    return /plantuml|puml/i.test(text) ? findPlantumlBlocks(text) : [];
  }

  /** 先按键匹配；行号漂移导致旧键失效时按源码找回同一块，避免使用陈旧行号 */
  private currentBlock(blocks: FencedBlock[] | null, snapshot: BlockSnapshot): FencedBlock | null {
    if (!blocks) return null;
    const exact = blocks.find(
      (block) => toOwnerKey(snapshot.sourcePath, block.startLine) === snapshot.ownerKey,
    );
    if (exact) return exact;
    const same = blocks.find((block) => sameSource(block.source, snapshot.source));
    if (same) return same;
    if (blocks.length === 0) return null;
    // 行号漂移 + 源码同时变化：关联到与旧行号最近的块，至少不再使用陈旧行号
    return blocks.reduce((best, block) => (
      Math.abs(block.startLine - snapshot.lineStart) < Math.abs(best.startLine - snapshot.lineStart)
        ? block
        : best
    ));
  }

  private syncEditor(editor: Editor, path: string): void {
    if (this.disposed) return;
    if (this.host.isBlocked()) {
      // 节流器可能在组合开始后才到期：这里再拦一次，改由 flush 补跑
      this.host.deferEditorSync(path, () => this.syncEditorNow(editor, path));
      return;
    }
    this.activeEditor = editor;
    watchEditor(this.editorWatch, editor, path, () => {
      const latest = this.editorWatch.paths.get(editor);
      if (latest) this.host.handleEditorChange(editor, latest);
    });
    const text = editor.getValue();
    const line = editor.getCursor().line;

    const blocks = /plantuml|puml/i.test(text) ? findPlantumlBlocks(text) : [];
    debug('editor:sync', { path: ownerTag(path), blocks: blocks.length, cursorLine: line });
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
    if ((this.host.children.get(ownerKey)?.size ?? 0) > 0) {
      this.leaveActive();
      return;
    }
    // 块 A → 块 B 直接跳转时也要先发出 A 的离开信号（隐藏 A）再显示 B
    if (this.insideBlock && this.activeKey !== ownerKey) this.leaveActive();
    const entered = !this.insideBlock || this.activeKey !== ownerKey;
    if (!hit.source.trim()) { // 整段删空：作废在飞请求与旧快照，直接以空状态推进浮窗
      this.host.applyEmpty(
        ownerKey,
        this.host.registry.ensure(ownerKey, path, hit.source, hit.startLine),
        '',
      );
    }
    const snapshot = this.host.registry.get(ownerKey);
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
    const needsRender = !snapshot || !sameSource(snapshot.source, hit.source)
      || (snapshot.svg === null && snapshot.phase === 'idle');
    if (hit.source.trim() && needsRender) {
      this.host.schedule(ownerKey, path, hit.source, hit.startLine, 'edit');
    }
  }

  private refreshActive(ownerKey: string): void {
    if (this.host.isBlocked()) return;
    if (this.activeKey !== ownerKey) return;
    // 光标已离开：保留快照供重新进入时恢复，但不再推给浮窗，避免迟到的渲染结果把它重新拉起
    if (!this.insideBlock) return;
    const snapshot = this.host.registry.get(ownerKey);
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
    const floating = this.host.floating();
    if (!this.activeKey || !floating?.onBlockLeave) return;
    try {
      floating.onBlockLeave(this.activeKey);
    } catch {
      // 浮窗异常不得影响内联渲染
    }
  }

  private syncErrorHighlight(snapshot: BlockSnapshot | null): void {
    const blocked = () => this.host.isBlocked();
    if (!this.insideBlock || !this.activeEditor || !snapshot) {
      this.errorHighlighter.clear(blocked);
      return;
    }
    this.errorHighlighter.show(this.activeEditor, snapshot, blocked);
  }

  private childrenForPath(path: string): RenderedBlock[] {
    const result: RenderedBlock[] = [];
    for (const set of this.host.children.values()) {
      for (const child of set) if (child.sourcePath === path) result.push(child);
    }
    return result;
  }
}
