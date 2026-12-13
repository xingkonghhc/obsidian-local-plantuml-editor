/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 统一管理编辑器 feature 契约、Compartment 注册、批量重配与卸载清理。
 */

import { Compartment, type Extension, type StateEffect } from '@codemirror/state';
import type { Plugin } from 'obsidian';
import { completionFeature } from './completion/index';
import { compositionExtension } from './composition';
import { highlightFeature } from './highlight/index';
import { indentFeature } from './indent/index';
import type { EditorSettings } from './shared/types';

// 全仓库只有本模块创建 Compartment、调用 registerEditorExtension 与遍历编辑器。

export { compositionFeature } from './composition';

/** feature 身份；新增成员属于契约变更，需同步架构文档 */
export type EditorFeatureId = 'highlight' | 'completion' | 'indent' | 'composition';

/** feature 运行期上下文；settings 是当前快照，getSettings 永远读取最新设置 */
export interface EditorFeatureContext {
  /** 注册/重配时的设置快照；只读，不得缓存后跨设置变更使用 */
  readonly settings: EditorSettings;
  /** 读取最新设置；扩展在运行期（每次绘制/每次补全）必须调用它 */
  getSettings(): EditorSettings;
  /** 登记随插件卸载的清理动作；仅 setup 可调用 */
  addDisposable(dispose: () => void): void;
}

/** 一个编辑器功能的描述符；实现放在各 feature 目录的 index.ts */
export interface EditorFeature {
  readonly id: EditorFeatureId;
  /** 总开关：由当前设置决定该 feature 是否应有扩展 */
  isEnabled(settings: EditorSettings): boolean;
  /**
   * 构造 CodeMirror 扩展。
   * 必须无副作用、可重复调用；不得自己注册/重配 Compartment。
   * 扩展内部必须通过 context.getSettings() 做运行时判定。
   */
  createExtension(context: EditorFeatureContext): Extension;
  /** 可选：一次性全局副作用（样式注入等）；清理动作通过 addDisposable 登记 */
  setup?(context: EditorFeatureContext): void;
}

/** 对外暴露的注册表句柄；同一插件始终返回同一个实例 */
export interface EditorFeatureRegistry {
  readonly features: readonly EditorFeature[];
  /** 重新计算所有 feature 的扩展并批量重配已打开编辑器 */
  refresh(): void;
  /** 逐个 feature 重配 */
  refreshFeature(id: EditorFeatureId): void;
  dispose(): void;
}

/** 默认 feature 列表；新增 feature 只需在此追加一项 */
const DEFAULT_EDITOR_FEATURES: readonly EditorFeature[] = [
  highlightFeature,
  completionFeature,
  indentFeature,
];

/** 单个 feature 的注册状态 */
interface FeatureHandle {
  feature: EditorFeature;
  compartment: Compartment;
  /** 首次注册时放入 Compartment 的扩展；即使 feature 关闭也必须是扩展本身 */
  initial: Extension;
  disposables: Array<() => void>;
}

/** 单个插件的注册状态 */
interface PluginEntry {
  getSettings: () => EditorSettings;
  handles: Map<EditorFeatureId, FeatureHandle>;
  disposeRegistered: boolean;
  disposed: boolean;
  /** 组合输入扩展是否已随首次注册挂载；它始终启用且不参与重配 */
  compositionRegistered: boolean;
  registry: EditorFeatureRegistry;
}

/** 每个插件实例一份注册状态；插件卸载后删除 */
const entries = new WeakMap<Plugin, PluginEntry>();

/** CM6 视图的最小结构；只用于派发 Compartment 重配，避免依赖 Obsidian 内部类型 */
interface CodeMirrorView {
  dispatch(spec: { effects: readonly StateEffect<unknown>[] }): void;
}

/** 记录并忽略单个 feature 的异常；不弹 Notice，避免打断用户 */
function warnFeature(id: EditorFeatureId, phase: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  console.warn(`[plantuml] 编辑器功能 ${id} 在 ${phase} 阶段失败：${detail}`);
}

/** 构造一次性的 feature 上下文；settings 为调用瞬间的快照 */
function contextFor(entry: PluginEntry, handle: FeatureHandle): EditorFeatureContext {
  return {
    settings: entry.getSettings(),
    getSettings: () => entry.getSettings(),
    addDisposable: (dispose) => {
      handle.disposables.push(dispose);
    },
  };
}

/** 构造扩展；失败时降级为空扩展，保证其他 feature 继续工作 */
function buildExtension(entry: PluginEntry, handle: FeatureHandle): Extension {
  try {
    return handle.feature.createExtension(contextFor(entry, handle));
  } catch (error) {
    warnFeature(handle.feature.id, 'createExtension', error);
    return [];
  }
}

/** 按最新设置计算扩展：关闭时返回空扩展，由 registry 显式移除 */
function extensionFor(entry: PluginEntry, handle: FeatureHandle): Extension {
  try {
    if (!handle.feature.isEnabled(entry.getSettings())) return [];
  } catch (error) {
    warnFeature(handle.feature.id, 'isEnabled', error);
    return [];
  }
  return buildExtension(entry, handle);
}

/** 创建 feature 句柄：先执行一次 setup，再放入运行时门控的扩展 */
function createHandle(entry: PluginEntry, feature: EditorFeature): FeatureHandle {
  const handle: FeatureHandle = {
    feature,
    compartment: new Compartment(),
    initial: [],
    disposables: [],
  };

  try {
    feature.setup?.(contextFor(entry, handle));
  } catch (error) {
    warnFeature(feature.id, 'setup', error);
  }

  // 关键不变量：初始值永远是扩展本身，不能用 []，否则关闭后再开启时新编辑器拿不到功能
  handle.initial = buildExtension(entry, handle);
  return handle;
}

/** 遍历已打开编辑器；宿主缺少 iterateAllLeaves 时静默跳过 */
function forEachEditorView(plugin: Plugin, visit: (view: CodeMirrorView) => void): void {
  const workspace = (plugin.app as unknown as {
    workspace?: {
      iterateAllLeaves?: (callback: (leaf: unknown) => void) => void;
    };
  } | undefined)?.workspace;
  if (!workspace?.iterateAllLeaves) return;

  workspace.iterateAllLeaves((leaf) => {
    const view = (leaf as { view?: { editor?: { cm?: CodeMirrorView } } })
      .view?.editor?.cm;
    if (view) visit(view);
  });
}

/** 每个编辑器只派发一次事务；已卸载或正在替换的编辑器忽略 */
function dispatchEffects(plugin: Plugin, effects: readonly StateEffect<unknown>[]): void {
  if (effects.length === 0) return;
  forEachEditorView(plugin, (view) => {
    try {
      view.dispatch({ effects });
    } catch {
      // 编辑器已卸载或正在替换：忽略，下一次设置变更会重新同步
    }
  });
}

/**
 * 把新增 feature 的 Compartment 一次性交给宿主；缺失 registerEditorExtension 时降级。
 * 组合输入扩展不占用 Compartment：始终启用，且不需要随设置重配。
 */
function registerCompartments(
  plugin: Plugin,
  handles: readonly FeatureHandle[],
  includeComposition: boolean,
): void {
  if (handles.length === 0) return;
  const host = plugin as Plugin & {
    registerEditorExtension?: (extension: Extension) => void;
  };
  if (!host.registerEditorExtension) return;

  try {
    const extensions: Extension[] = handles.map((handle) => handle.compartment.of(handle.initial));
    if (includeComposition) extensions.push(compositionExtension);
    host.registerEditorExtension(extensions);
  } catch (error) {
    console.warn(`[plantuml] 注册编辑器扩展失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 登记一次卸载清理；同一插件只登记一次，避免重复 dispose */
function registerDispose(plugin: Plugin, entry: PluginEntry): void {
  if (entry.disposeRegistered) return;
  entry.disposeRegistered = true;

  const host = plugin as Plugin & { register?: (cleanup: () => void) => void };
  try {
    host.register?.(() => disposeEntry(plugin, entry));
  } catch {
    // 宿主未实现 register 时无需清理；registry 仍可在内存中释放
  }
}

/** 释放一个插件的全部 feature 资源；之后 refresh 为 no-op */
function disposeEntry(plugin: Plugin, entry: PluginEntry): void {
  if (entry.disposed) return;
  entry.disposed = true;

  for (const handle of entry.handles.values()) {
    for (const dispose of handle.disposables.splice(0)) {
      try {
        dispose();
      } catch {
        // 单个清理动作失败不得阻断其他 feature 的卸载
      }
    }
  }
  entry.handles.clear();
  entries.delete(plugin);
}

/** 重配一个 feature；未注册时 no-op */
function refreshHandle(plugin: Plugin, entry: PluginEntry, id: EditorFeatureId): void {
  if (entry.disposed) return;
  const handle = entry.handles.get(id);
  if (!handle) return;
  dispatchEffects(plugin, [handle.compartment.reconfigure(extensionFor(entry, handle))]);
}

/** 创建插件级注册表；方法与 entry 绑定，供外部句柄调用 */
function createRegistry(plugin: Plugin, entry: PluginEntry): EditorFeatureRegistry {
  return {
    get features(): readonly EditorFeature[] {
      return [...entry.handles.values()].map((handle) => handle.feature);
    },
    refresh: () => {
      if (entry.disposed) return;
      const effects = [...entry.handles.values()]
        .map((handle) => handle.compartment.reconfigure(extensionFor(entry, handle)));
      dispatchEffects(plugin, effects);
    },
    refreshFeature: (id) => refreshHandle(plugin, entry, id),
    dispose: () => disposeEntry(plugin, entry),
  };
}

/**
 * 注册编辑器 feature；对同一 plugin 幂等。
 * getSettings 必须返回最新设置，不得返回注册时的快照。
 */
export function registerEditorFeatures(
  plugin: Plugin,
  getSettings: () => EditorSettings,
  features: readonly EditorFeature[] = DEFAULT_EDITOR_FEATURES,
): EditorFeatureRegistry {
  let entry = entries.get(plugin);

  if (!entry) {
    const created = {
      getSettings,
      handles: new Map<EditorFeatureId, FeatureHandle>(),
      disposeRegistered: false,
      disposed: false,
      compositionRegistered: false,
    } as PluginEntry;
    created.registry = createRegistry(plugin, created);
    entries.set(plugin, created);
    entry = created;
  } else {
    // 重复注册只更新设置读取器，保留原 Compartment
    entry.getSettings = getSettings;
  }

  if (entry.disposed) return entry.registry;

  const added: FeatureHandle[] = [];
  for (const feature of features) {
    if (entry.handles.has(feature.id)) continue;
    const handle = createHandle(entry, feature);
    entry.handles.set(feature.id, handle);
    added.push(handle);
  }

  const includeComposition = !entry.compositionRegistered && added.length > 0;
  registerCompartments(plugin, added, includeComposition);
  if (includeComposition) entry.compositionRegistered = true;
  registerDispose(plugin, entry);
  return entry.registry;
}

/** 单 feature 注册；与全局注册共用同一个 registry */
export function registerEditorFeature(
  plugin: Plugin,
  feature: EditorFeature,
  getSettings: () => EditorSettings,
): void {
  registerEditorFeatures(plugin, getSettings, [feature]);
}

/** 设置变化后批量重配；插件未注册或已卸载时 no-op */
export function refreshEditorFeatures(plugin: Plugin): void {
  entries.get(plugin)?.registry.refresh();
}

/** 只重配一个 feature；插件未注册或已卸载时 no-op */
export function refreshEditorFeature(plugin: Plugin, id: EditorFeatureId): void {
  entries.get(plugin)?.registry.refreshFeature(id);
}

/** 插件卸载时释放全部 feature 资源 */
export function disposeEditorFeatures(plugin: Plugin): void {
  const entry = entries.get(plugin);
  if (entry) disposeEntry(plugin, entry);
}
