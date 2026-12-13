/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 定义编辑器功能设置的规范结构、默认值、旧 flat 键迁移与深比较纯函数。
 */

// 本模块只做数据归一化，不依赖 CodeMirror / Obsidian / DOM，可直接单测。

/** 语法高亮设置 */
export interface HighlightFeatureSettings {
  /** 总开关；false 时不产生任何装饰 */
  enabled: boolean;
}

/** 代码补全设置 */
export interface CompletionFeatureSettings {
  /** 总开关；false 时 Ctrl+Space 也不可用 */
  enabled: boolean;
  /**
   * 触发方式：
   * true  = 输入时自动弹出 + Ctrl+Space 手动触发
   * false = 仅 Ctrl+Space 手动触发
   */
  autoPopup: boolean;
}

/** 编辑器功能设置；唯一持久化真相，不再使用 flat 开关字段 */
export interface EditorSettings {
  highlight: HighlightFeatureSettings;
  completion: CompletionFeatureSettings;
}

/** 默认全部开启，与重构前行为一致 */
export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  highlight: { enabled: true },
  completion: { enabled: true, autoPopup: true },
};

/** 判断是否为普通对象；null 与数组都视为非法输入 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 是否显式声明了某个键；值为 undefined 也算声明，随后按“只有 false 才关闭”处理 */
function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 读取布尔开关：只有显式 false 才关闭；0、"false"、null、缺失一律视为开 */
function readFlag(record: Record<string, unknown>, key: string): boolean {
  return record[key] !== false;
}

/** 取嵌套分组对象；非法值按缺失处理，交由旧 flat 键补位 */
function groupOf(record: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = record[key];
  return isRecord(value) ? value : null;
}

/**
 * 读取单个开关，顺序为「嵌套优先，旧 flat 补位，最后默认开启」。
 * 嵌套与旧键同时存在时以嵌套为准，保证迁移后再次归一化不会翻转。
 */
function pickEnabled(
  nested: Record<string, unknown> | null,
  nestedKey: string,
  flatOwner: Record<string, unknown>,
  flatKey: string,
): boolean {
  if (nested && hasOwn(nested, nestedKey)) return readFlag(nested, nestedKey);
  if (hasOwn(flatOwner, flatKey)) return readFlag(flatOwner, flatKey);
  return true;
}

/** 返回一份全新的默认设置，避免调用方修改共享常量 */
export function createDefaultEditorSettings(): EditorSettings {
  return {
    highlight: { ...DEFAULT_EDITOR_SETTINGS.highlight },
    completion: { ...DEFAULT_EDITOR_SETTINGS.completion },
  };
}

/**
 * 把任意持久化数据（新嵌套 / 旧 flat / 混合 / 非法）归一为规范结构。
 * 纯函数、幂等，不读盘不写盘；非法输入返回默认值。
 */
export function normalizeEditorSettings(raw: unknown): EditorSettings {
  if (!isRecord(raw)) return createDefaultEditorSettings();

  // editor 合法时以它为容器；否则回落到整个对象，兼容旧 flat 键
  const container = groupOf(raw, 'editor') ?? raw;
  const highlight = groupOf(container, 'highlight');
  const completion = groupOf(container, 'completion');

  return {
    highlight: {
      enabled: pickEnabled(highlight, 'enabled', raw, 'highlightEnabled'),
    },
    completion: {
      enabled: pickEnabled(completion, 'enabled', raw, 'completionEnabled'),
      autoPopup: pickEnabled(completion, 'autoPopup', raw, 'completionAuto'),
    },
  };
}

/** 深比较；设置页据此判断是否需要重配编辑器扩展 */
export function editorSettingsEqual(left: EditorSettings, right: EditorSettings): boolean {
  return left.highlight.enabled === right.highlight.enabled
    && left.completion.enabled === right.completion.enabled
    && left.completion.autoPopup === right.completion.autoPopup;
}
