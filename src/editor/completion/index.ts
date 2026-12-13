/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 组装代码补全 feature 描述符、扩展工厂与旧 flat 补全设置兼容适配。
 */

import { autocompletion } from '@codemirror/autocomplete';
import type { CompletionSource } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { normalizeEditorSettings } from '../shared/types';
import type { EditorFeature } from '../registry';
import {
  createCompletionSource,
  type CompletionRuntimeSettings,
} from './source';

// 本模块不创建 Compartment、不遍历编辑器；注册与重配由 editor/registry 统一负责。

export { createCompletionSource, plantumlCompletionSource } from './source';
export type { CompletionRuntimeSettings, CompletionSettingsReader } from './source';

/** 旧兼容形状；新代码使用 EditorSettings['completion'] */
export interface CompletionSettings {
  /** 总开关；关闭后不注册补全扩展 */
  completionEnabled: boolean;
  /** 输入时自动弹出；关闭后仍可用 Ctrl+Space 手动触发 */
  completionAuto: boolean;
}

/** 默认开启补全与自动弹出 */
export const DEFAULT_COMPLETION_SETTINGS: CompletionSettings = {
  completionEnabled: true,
  completionAuto: true,
};

/** 判断是否为普通对象；null 与数组都视为非法输入 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把运行时形状、旧 flat 形状、嵌套 editor 形状或整个 PlantumlSettings
 * 归一为补全运行时设置；只有显式 false 才关闭。
 */
export function toCompletionRuntime(raw: unknown): CompletionRuntimeSettings {
  if (isRecord(raw) && !('editor' in raw) && !('completion' in raw)
    && ('enabled' in raw || 'autoPopup' in raw)) {
    return { enabled: raw.enabled !== false, autoPopup: raw.autoPopup !== false };
  }
  const completion = normalizeEditorSettings(raw).completion;
  return { enabled: completion.enabled, autoPopup: completion.autoPopup };
}

/** 总开关；兼容旧 flat 键 completionEnabled 与新嵌套结构 */
export function isCompletionEnabled(settings: unknown): boolean {
  return toCompletionRuntime(settings).enabled;
}

/** 自动弹出开关；兼容旧 flat 键 completionAuto 与新嵌套结构 */
export function isCompletionAuto(settings: unknown): boolean {
  return toCompletionRuntime(settings).autoPopup;
}

/** 从插件设置（或任意持久化对象）读出旧形状的补全开关 */
export function readCompletionSettings(raw: unknown): CompletionSettings {
  const runtime = toCompletionRuntime(raw);
  return {
    completionEnabled: runtime.enabled,
    completionAuto: runtime.autoPopup,
  };
}

/**
 * 创建补全源；接受旧 CompletionSettings 形状的读取器，内部映射到运行时设置。
 * 每次调用补全都重新读取，保证设置变更立即生效。
 */
export function createPlantumlCompletionSource(
  getSettings: () => unknown = () => DEFAULT_COMPLETION_SETTINGS,
): CompletionSource {
  return createCompletionSource(() => toCompletionRuntime(getSettings()));
}

/**
 * 创建补全扩展。
 * activateOnTyping 固定为 true；「仅 Ctrl+Space」在补全源内按 context.explicit 判定，
 * 因此新打开的编辑器不会沿用注册时的旧开关形态。
 */
export function createPlantumlCompletionExtension(
  getSettings: () => unknown = () => DEFAULT_COMPLETION_SETTINGS,
): Extension {
  return autocompletion({
    override: [createPlantumlCompletionSource(getSettings)],
    activateOnTyping: true,
  });
}

/** 代码补全 feature：只描述开关与扩展构造，不持有 Compartment */
export const completionFeature: EditorFeature = {
  id: 'completion',
  isEnabled: (settings) => settings.completion.enabled,
  createExtension: (context) => createPlantumlCompletionExtension(
    () => context.getSettings().completion,
  ),
};
