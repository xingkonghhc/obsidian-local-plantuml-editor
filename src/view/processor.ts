/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 注册 plantuml/puml 代码块处理器并提供 activeBlock/全量刷新等对外入口。
 */

import type { Plugin } from 'obsidian';
import type { FloatingBlockRef } from '../types';
import {
  ProcessorRuntime,
  type ActiveBlockListener,
  type ProcessorDeps,
} from './processor-runtime';
import { createCodeBlockHandler } from './processor-block';

export type { ActiveBlockListener, ProcessorDeps } from './processor-runtime';

/** 模块级单例运行时；重复 register 只更新依赖 */
let runtime: ProcessorRuntime | null = null;
let pendingDeps: ProcessorDeps | null = null;

/**
 * 注册 plantuml 与 puml 两个代码块标识，共用同一 handler 工厂。
 * 可重复调用：已注册时只更新依赖。
 */
export function registerCodeBlockProcessor(plugin: Plugin, deps?: ProcessorDeps): void {
  if (deps) pendingDeps = deps;
  if (runtime) {
    if (deps) runtime.setDeps(deps);
    return;
  }

  const current = new ProcessorRuntime(plugin, pendingDeps);
  runtime = current;

  const handler = createCodeBlockHandler(current);
  plugin.registerMarkdownCodeBlockProcessor('plantuml', handler);
  plugin.registerMarkdownCodeBlockProcessor('puml', handler);
  plugin.registerEvent(plugin.app.vault.on('modify', (file) => current.handleFileModified(file)));
  plugin.registerEvent(plugin.app.workspace.on('editor-change', (editor, info) => {
    current.handleEditorChange(editor, info.file?.path);
  }));
  plugin.register(() => {
    current.dispose();
    if (runtime === current) {
      runtime = null;
      // 插件被禁用/热重载后，避免下一次注册复用已销毁的 renderer
      pendingDeps = null;
    }
  });
}

/** 依赖后置注入：组合根可在 register 之前或之后调用 */
export function configureCodeBlockProcessor(deps: ProcessorDeps | null): void {
  pendingDeps = deps;
  runtime?.setDeps(deps);
}

/** 浮窗读取当前活动块；未交互时为 null */
export function getActiveBlock(): FloatingBlockRef | null {
  return runtime?.getActive() ?? null;
}

/** 订阅 activeBlock 变化；返回取消订阅函数 */
export function onActiveBlockChange(listener: ActiveBlockListener): () => void {
  if (!runtime) return () => {};
  return runtime.subscribe(listener);
}

/** 设置路径变更后强制重渲染所有已知块（缓存已由 renderer.reset 清空） */
export function refreshAllPlantumlBlocks(): void {
  runtime?.refreshAll();
}

/** 预览模式切换后立即求值当前光标块（不等待下一次 editor-change） */
export function syncActivePlantumlBlock(): void {
  runtime?.syncActiveBlockFromEditor();
}
