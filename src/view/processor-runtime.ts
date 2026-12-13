/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现代码块渲染运行时：防抖调度、序号门、在飞请求取消、组合输入门禁与延迟补渲染。
 */

import type {
  Editor,
  MarkdownSectionInformation,
  Plugin,
  TAbstractFile,
} from 'obsidian';
import type { FloatingApi, FloatingBlockRef, PreviewMode, Renderer } from '../types';
import { Debouncer, DEFAULT_DEBOUNCE_MS, FLOATING_DEBOUNCE_MS, SYSTEM_TIMERS, type TimerApi } from './debounce';
import {
  BlockRegistry,
  applyRenderFailure,
  applyRenderSuccess,
  beginRender,
  countLines,
  createEmptySnapshot,
  hasSvgForSource,
  sameSource,
  type BlockSnapshot,
} from './state';
import {
  adoptSvg as adoptResolvedSvg,
  canScheduleMount as canScheduleMountSnapshot,
  resolveMount as resolveMountSnapshot,
  type MountResolution,
} from './mount-resolution';
import { shouldSchedule, type RenderTrigger } from './trigger-policy';
import { blockTitle } from './floating-bridge';
import { onCompositionChange, isAnyComposing, isEditorComposing } from '../editor/composition';
import { debug, log } from '../diagnostics/logger';
import { ownerTag } from './log-tag';
import { CompositionGate } from './composition-gate';
import {
  RuntimeSync,
  type ActiveBlockListener,
  type RenderedBlock,
  type SyncHost,
} from './runtime-sync';

export type { ActiveBlockListener, RenderedBlock } from './runtime-sync';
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

const EDITOR_THROTTLE_MS = 50;
/** 全局单调序号：所有代码块与保存强制刷新共用，保证不会出现重复 seq */
let seqCounter = 0;
function nextSeq(): number {
  seqCounter += 1;
  return seqCounter;
}

/** 处理器运行时：持有状态注册表、防抖器、在飞请求与组合门；模块级单实例，随插件注册创建、随卸载销毁。 */
export class ProcessorRuntime {
  readonly registry = new BlockRegistry();
  readonly children = new Map<string, Set<RenderedBlock>>();
  deps: ProcessorDeps | null;

  private readonly plugin: Plugin;
  private readonly timers: TimerApi;
  private readonly debouncer: Debouncer;
  private readonly aborts = new Map<string, AbortController>();
  private readonly generations = new Map<string, number>();
  private readonly gate = new CompositionGate();
  private readonly sync: RuntimeSync;
  private readonly offComposition: () => void;
  private disposed = false;

  constructor(plugin: Plugin, deps: ProcessorDeps | null) {
    this.plugin = plugin;
    this.deps = deps;
    this.timers = deps?.timers ?? SYSTEM_TIMERS;
    this.debouncer = new Debouncer({ timers: this.timers });
    const host: SyncHost = {
      plugin,
      registry: this.registry,
      children: this.children,
      isBlocked: () => this.gate.isBlocked(),
      floating: () => this.deps?.floating,
      isKeyBusy: (ownerKey) => this.isKeyBusy(ownerKey),
      cancelPending: (ownerKey) => this.cancelPendingRender(ownerKey),
      flushPending: (ownerKey) => {
        if (!this.debouncer.hasPending(ownerKey)) return false;
        this.debouncer.flush(ownerKey);
        return true;
      },
      deferEditorSync: (key, task) => this.gate.defer('editor-sync', key, task),
      deferFileModified: (file) => {
        this.gate.defer('file-modified', file.path, () => this.handleFileModified(file));
        log('ime:defer', { action: 'file-modified', path: ownerTag(file.path) });
      },
      handleEditorChange: (editor, path) => this.handleEditorChange(editor, path),
      schedule: (ownerKey, sourcePath, source, lineStart, trigger) => {
        this.schedule(ownerKey, sourcePath, source, lineStart, trigger);
      },
      applyEmpty: (ownerKey, base, source) => this.applyEmpty(ownerKey, base, source),
    };
    this.sync = new RuntimeSync(host, this.timers, EDITOR_THROTTLE_MS);
    this.offComposition = onCompositionChange((_view, composing) => {
      if (composing) this.noteCompositionStart();
      else this.noteCompositionEnd();
    });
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
  /** 组合门当前是否关闭渲染写入 */
  isCompositionBlocked(): boolean {
    return this.gate.isBlocked();
  }

  /** 进入组合：取消防抖，后续调度/通知/保存/编辑器同步只入队 */
  noteCompositionStart(): void {
    if (this.disposed || this.gate.isBlocked()) return;
    this.gate.begin();
    // 组合期间不再有任何防抖请求；被取消的键恢复空闲，结束后由 flush 重新求值
    for (const key of this.debouncer.pendingKeys()) this.cancelPendingRender(key);
    this.debouncer.cancelAll();
  }

  /** 离开组合：先补同步编辑器，再按固定顺序执行延迟队列 */
  noteCompositionEnd(): void {
    if (this.disposed || !this.gate.isBlocked()) return;
    this.gate.end();
    this.flushComposition();
  }

  /** 组合中的块挂载：只记录待办，不创建 InlineView */
  deferBlockMount(ownerKey: string, task: () => void): void {
    this.gate.defer('mount', ownerKey, task);
    log('block:defer-mount', { owner: ownerTag(ownerKey) });
  }

  /** mount 唯一谓词；peek 命中、已有当前图、空块、错误态同源码、在飞请求都不再请求 */
  canScheduleMount(
    ownerKey: string,
    snapshot: BlockSnapshot | null,
    source: string,
    peekHit: boolean,
  ): boolean {
    return canScheduleMountSnapshot({
      snapshot,
      source,
      peekHit,
      inFlight: this.aborts.has(ownerKey),
    });
  }

  /**
   * 源码变化：先过触发门禁，允许后才进入 stale/rendering 并在防抖窗口后发出请求。
   * 组合期间 mount/manual 入队保留，edit/save/leave 直接丢弃。
   */
  schedule(
    ownerKey: string,
    sourcePath: string,
    source: string,
    lineStart = 0,
    trigger: RenderTrigger = 'manual',
  ): void {
    if (this.disposed || !this.deps) return;
    if (this.gate.isBlocked()) {
      if (trigger === 'mount' || trigger === 'manual') {
        this.gate.defer(trigger === 'mount' ? 'mount' : 'schedule', ownerKey, () => {
          const latest = this.registry.get(ownerKey);
          this.schedule(ownerKey, sourcePath, latest?.source ?? source, lineStart, trigger);
        });
        log('ime:defer', {
          action: 'schedule',
          trigger,
          owner: ownerTag(ownerKey),
          sourceLines: countLines(source),
        });
      } else {
        debug('render:skip', { trigger, reason: 'ime', owner: ownerTag(ownerKey) });
      }
      return;
    }

    const snapshot = this.registry.get(ownerKey) ?? null;
    // 同源码且已就绪：重挂载不得重新 beginRender/stale/notify
    if (trigger !== 'manual' && snapshot && sameSource(snapshot.source, source)
      && hasSvgForSource(snapshot, source) && snapshot.phase === 'idle'
      && !this.debouncer.hasPending(ownerKey) && !this.aborts.has(ownerKey)) {
      debug('render:skip', { trigger, reason: 'same-source', owner: ownerTag(ownerKey) });
      return;
    }
    // 错误态同源码：保持错误卡，只有源码变化或显式重试才重新请求
    if (trigger === 'mount' && snapshot && snapshot.phase === 'error'
      && sameSource(snapshot.source, source)) {
      debug('render:skip', { trigger, reason: 'error-same-source', owner: ownerTag(ownerKey) });
      return;
    }

    // 行范围以本次源码为准：空块回填时旧快照的 lineCount 会误判光标在块外
    const cursorInside = this.isCursorInsideBlock(
      sourcePath,
      snapshot?.lineStart ?? lineStart,
      countLines(source),
    );
    if (!shouldSchedule({ trigger, snapshot, source, cursorInside })) {
      debug('render:skip', { trigger, reason: 'gate', owner: ownerTag(ownerKey), cursorInside });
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

    const delayMs = this.deps?.getPreviewMode?.() === 'floating'
      ? FLOATING_DEBOUNCE_MS
      : DEFAULT_DEBOUNCE_MS;
    debug('render:schedule', {
      trigger,
      owner: ownerTag(ownerKey),
      phase: next.phase,
      sourceLines: countLines(source),
      delayMs,
    });
    this.debouncer.schedule(ownerKey, () => {
      void this.request(ownerKey, sourcePath, source);
    }, delayMs);
  }

  refresh(ownerKey: string): void {
    const snapshot = this.registry.get(ownerKey);
    if (!snapshot || this.disposed) return;
    if (this.gate.isBlocked()) {
      this.gate.defer('refresh', ownerKey, () => this.refresh(ownerKey));
      log('ime:defer', { action: 'refresh', owner: ownerTag(ownerKey) });
      return;
    }
    this.debouncer.cancel(ownerKey);
    void this.request(ownerKey, snapshot.sourcePath, snapshot.source);
  }

  /** 设置变更后的全量刷新；同一 (path, source) 只请求一次，避免克隆键造成双倍请求 */
  refreshAll(): void {
    if (this.disposed) return;
    if (this.gate.isBlocked()) {
      this.gate.defer('refresh', 'all', () => this.refreshAll());
      log('ime:defer', { action: 'refresh-all' });
      return;
    }
    const seen = new Set<string>();
    for (const snapshot of this.registry.list()) {
      const key = `${snapshot.sourcePath}\u0000${snapshot.source}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.refresh(snapshot.ownerKey);
    }
  }
  /** 挂载：按源码认领/迁移/克隆/新建快照，不发起请求；同帧可用 svg 由调用方 render */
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
    return this.sync.isCursorInsideBlock(sourcePath, lineStart, lineCount);
  }

  isCursorInside(sourcePath: string, section: MarkdownSectionInformation | null): boolean {
    return this.sync.isCursorInside(sourcePath, section);
  }

  /** 自动保存：组合期间延迟；源码未变的块不重新渲染 */
  handleFileModified(file: TAbstractFile): void {
    if (this.disposed) return;
    this.sync.handleFileModified(file);
  }

  /** 编辑器变更：组合期间（含 compositionstart 丢失）延迟同步，不进入节流器 */
  handleEditorChange(editor: Editor, path: string | undefined): void {
    if (this.disposed || !path) return;
    const composing = isEditorComposing(editor);
    // 回退读取到组合已结束却仍卡在门内：视为 compositionend 丢失，强制收尾
    if (this.gate.isBlocked() && !composing && !isAnyComposing()) this.noteCompositionEnd();
    if (this.gate.isBlocked() || composing) {
      if (!this.gate.isBlocked()) this.noteCompositionStart();
      this.gate.defer('editor-sync', path, () => this.sync.syncEditorNow(editor, path));
      log('ime:defer', { action: 'editor-sync', path: ownerTag(path) });
      return;
    }
    this.sync.pushEditorChange(editor, path);
  }

  activate(ownerKey: string): void {
    this.sync.activate(ownerKey);
  }

  /** 组合期间返回 null：浮窗 resync 不得绕过门禁直接 bindTo */
  getActive(): FloatingBlockRef | null {
    if (this.gate.isBlocked()) return null;
    return this.sync.getActive();
  }

  syncActiveBlockFromEditor(): void {
    if (this.disposed) return;
    this.sync.syncActiveBlockFromEditor();
  }

  subscribe(listener: ActiveBlockListener): () => void {
    return this.sync.subscribe(listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offComposition();
    this.gate.clear();
    this.debouncer.dispose();
    this.sync.dispose();
    for (const controller of this.aborts.values()) controller.abort();
    this.aborts.clear();
    this.generations.clear();
    this.children.clear();
    this.registry.clear();
    this.deps = null;
  }

  /** 组合结束：补一次编辑器同步，再按 mount→notify→file→refresh→editor-sync→schedule 执行待办 */
  private flushComposition(): void {
    const startedAt = Date.now();
    this.gate.defer('editor-sync', 'active', () => this.sync.syncActiveBlockFromEditor());
    const stats = this.gate.flush();
    log('ime:flush', {
      executed: stats.executed,
      dropped: stats.dropped,
      errors: stats.errors,
      remaining: stats.remaining,
      durationMs: Date.now() - startedAt,
    });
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
    if (result.status === 'cancelled') {
      debug('render:result', { status: 'cancelled', owner: ownerTag(ownerKey) });
      return;
    }

    const current = this.registry.get(ownerKey);
    if (!current) return;
    const next = result.status === 'ok'
      ? applyRenderSuccess(current, result, source)
      : applyRenderFailure(current, result.error, result.seq);
    if (next === current) { // 过期或重复结果：序号门直接丢弃
      debug('render:result', { status: result.status, owner: ownerTag(ownerKey), applied: false });
      return;
    }

    this.registry.set(next);
    // 组合中状态机照常推进，DOM 表现由 notify 门禁延迟
    debug('render:result', {
      status: result.status,
      owner: ownerTag(ownerKey),
      applied: true,
      deferred: this.gate.isBlocked(),
      phase: next.phase,
    });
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

  /** 组合期间只记录待办：flush 时读取注册表最新快照，避免上屏旧闭包 */
  private notify(ownerKey: string, snapshot: BlockSnapshot): void {
    if (this.gate.isBlocked()) {
      this.gate.defer('notify', ownerKey, () => this.sync.notify(ownerKey));
      log('ime:defer', { action: 'notify', owner: ownerTag(ownerKey), phase: snapshot.phase });
      return;
    }
    this.sync.notify(ownerKey);
  }

  /** 键是否仍有子视图、防抖或在飞请求；迁移快照时避免抢占 */
  private isKeyBusy(ownerKey: string): boolean {
    return (this.children.get(ownerKey)?.size ?? 0) > 0
      || this.debouncer.hasPending(ownerKey)
      || this.aborts.has(ownerKey);
  }
}
