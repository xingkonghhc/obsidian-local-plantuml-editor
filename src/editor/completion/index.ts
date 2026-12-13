/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 组装代码补全 feature 描述符、扩展工厂与旧 flat 补全设置兼容适配。
 */

import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionStatus,
  currentCompletions,
  moveCompletionSelection,
  pickedCompletion,
  startCompletion,
} from '@codemirror/autocomplete';
import type { CompletionSource } from '@codemirror/autocomplete';
import { Prec, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { debug, getLastCompletion, log } from '../../diagnostics/logger';
import { isViewComposing } from '../composition';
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

/** 读取当前弹窗候选标签；只用于诊断字段 */
function popupLabels(state: EditorView['state']): string[] {
  return currentCompletions(state).map((option) => option.label);
}

/** 记录一次候选接受；只写位置与长度等诊断字段 */
function logAccept(transaction: Transaction, view: EditorView): void {
  const completion = transaction.annotation(pickedCompletion);
  if (!completion) return;

  let from = -1;
  let to = -1;
  let inserted = 0;
  transaction.changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
    if (from >= 0) return;
    from = fromA;
    to = toA;
    inserted = text.length;
  });

  log('completion:accept', {
    accepted: true,
    input: transaction.isUserEvent('input.complete') ? 'input.complete' : 'other',
    from,
    to,
    inserted,
    label: completion.label,
    kind: completion.type ?? null,
    composing: isViewComposing(view),
  });
}

/**
 * 补全弹窗诊断扩展：组合开始关闭弹窗，记录 open/close-on-compose 与候选接受。
 * 弹窗本身仍由 autocompletion 管理，本扩展只做门禁与日志。
 */
function createCompletionPopupWatcher(): Extension {
  const lastStatus = new WeakMap<EditorView, string | null>();
  return [
    EditorView.domEventHandlers({
      compositionstart: (_event, view) => {
        const current = popupLabels(view.state);
        const ours = [...getLastCompletion()];
        const status = completionStatus(view.state);
        closeCompletion(view);
        debug('completion:popup', {
          action: 'close-on-compose',
          status,
          options: current.length,
          current,
          ours,
          composing: true,
          reason: 'compositionstart',
        });
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      const status = completionStatus(update.state);
      const previous = lastStatus.get(update.view) ?? null;
      if (status !== previous) {
        lastStatus.set(update.view, status);
        if (status === 'active') {
          const current = popupLabels(update.state);
          debug('completion:popup', {
            action: 'open',
            status,
            options: current.length,
            current,
            ours: [...getLastCompletion()],
            composing: isViewComposing(update.view),
            reason: 'completion-status',
          });
        }
      }
      for (const transaction of update.transactions) logAccept(transaction, update.view);
    }),
  ];
}

/**
 * 补全键位扩展。
 * 关闭 autocompletion 默认键位后，由本扩展接管：Tab 接受、Ctrl-Space 触发、
 * Escape 关闭、方向键/翻页键移动选中项。
 * Enter 不绑定 acceptCompletion：弹窗打开时只关闭弹窗并返回 false，
 * 让默认 Enter 继续插入换行；成员行续行仍由 indent feature 处理。
 */
export function createCompletionKeymap(): Extension {
  return Prec.highest(keymap.of([
    // 无弹窗时 acceptCompletion 返回 false，Tab 交回默认缩进 / 片段跳转
    { key: 'Tab', run: acceptCompletion },
    { key: 'Ctrl-Space', run: startCompletion },
    { key: 'Escape', run: closeCompletion },
    { key: 'ArrowDown', run: moveCompletionSelection(true) },
    { key: 'ArrowUp', run: moveCompletionSelection(false) },
    { key: 'PageDown', run: moveCompletionSelection(true, 'page') },
    { key: 'PageUp', run: moveCompletionSelection(false, 'page') },
    // Enter 永不接受候选；关闭弹窗后仍返回 false，保持换行语义
    {
      key: 'Enter',
      run: (view) => {
        if (completionStatus(view.state) !== 'active') return false;
        closeCompletion(view);
        return false;
      },
    },
  ]));
}

/**
 * 创建补全扩展。
 * activateOnTyping 固定为 true；「仅 Ctrl+Space」在补全源内按 context.explicit 判定，
 * 因此新打开的编辑器不会沿用注册时的旧开关形态。
 * defaultKeymap 关闭 CodeMirror 默认 completionKeymap（其 Enter 会接受候选），
 * 改由 createCompletionKeymap 接管补全相关键位。
 */
export function createPlantumlCompletionExtension(
  getSettings: () => unknown = () => DEFAULT_COMPLETION_SETTINGS,
): Extension {
  return [
    autocompletion({
      override: [createPlantumlCompletionSource(getSettings)],
      activateOnTyping: true,
      defaultKeymap: false,
    }),
    createCompletionKeymap(),
    createCompletionPopupWatcher(),
  ];
}

/** 代码补全 feature：只描述开关与扩展构造，不持有 Compartment */
export const completionFeature: EditorFeature = {
  id: 'completion',
  isEnabled: (settings) => settings.completion.enabled,
  createExtension: (context) => createPlantumlCompletionExtension(
    () => context.getSettings().completion,
  ),
};
