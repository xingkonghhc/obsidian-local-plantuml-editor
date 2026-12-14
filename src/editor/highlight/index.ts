/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 组装语法高亮 feature 描述符，并导出高亮的稳定 API 与旧键兼容读取。
 */

import { normalizeEditorSettings } from '../shared/types';
import type { EditorFeature } from '../registry';
import { createPlantumlHighlightExtension } from './extension';

// 本模块不创建 Compartment、不遍历编辑器；注册与重配由 editor/registry 统一负责。

export { HIGHLIGHT_CLASSES } from './decorations';
export { plantumlHighlightExtension, createPlantumlHighlightExtension } from './extension';

/**
 * 读取语法高亮开关。
 * 兼容旧 flat 键 highlightEnabled、新的 editor.highlight.enabled 与整体 PlantumlSettings；
 * 只有显式 false 才关闭，缺失或非法值一律视为开启。
 */
export function isHighlightEnabled(settings: unknown): boolean {
  return normalizeEditorSettings(settings).highlight.enabled;
}

/** 语法高亮 feature：只描述开关与扩展构造，配色由 styles.css 静态提供 */
export const highlightFeature: EditorFeature = {
  id: 'highlight',
  isEnabled: (settings) => settings.highlight.enabled,
  createExtension: (context) => createPlantumlHighlightExtension(
    () => context.getSettings().highlight.enabled,
  ),
};
