/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 定义内联图对齐的合法值、默认值、归一化与 body 数据属性写入/清理函数。
 */

/** 内联图水平对齐方式；只影响阅读/预览中的内联图 */
export type InlineImageAlign = 'left' | 'center' | 'right';

/** 内联图外观设置；当前仅包含对齐方式，浮窗与查看器不受影响 */
export interface InlineAppearanceSettings {
  /** 内联图水平对齐，默认靠左 */
  inlineAlign: InlineImageAlign;
}

/** 默认靠左；与旧版写死居中的行为不同，首次升级后内联图靠左显示 */
export const DEFAULT_INLINE_IMAGE_ALIGN: InlineImageAlign = 'left';

/** 默认外观设置；调用方应复制使用，避免修改共享常量 */
export const DEFAULT_INLINE_APPEARANCE: InlineAppearanceSettings = {
  inlineAlign: DEFAULT_INLINE_IMAGE_ALIGN,
};

/** body 上承载当前对齐方式的数据属性名；CSS 按它切换左右 margin 变量 */
const INLINE_ALIGN_ATTRIBUTE = 'data-plantuml-inline-align';

/** 合法对齐值白名单，供归一化与属性写入复用 */
const INLINE_ALIGNS: readonly InlineImageAlign[] = ['left', 'center', 'right'];

/** 把任意输入归一化为合法对齐值；未知或非法值回落到默认靠左 */
export function normalizeInlineAlign(value: unknown): InlineImageAlign {
  return INLINE_ALIGNS.includes(value as InlineImageAlign)
    ? value as InlineImageAlign
    : DEFAULT_INLINE_IMAGE_ALIGN;
}

/** 归一化持久化的 appearance 对象；缺失或结构非法时返回默认值，避免旧数据读到 undefined */
export function normalizeInlineAppearance(value: unknown): InlineAppearanceSettings {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as { inlineAlign?: unknown }
    : {};
  return { inlineAlign: normalizeInlineAlign(source.inlineAlign) };
}

/** 在文档 body 上写入对齐数据属性；CSS 通过该属性选择左右 margin 变量 */
export function applyInlineAlign(doc: Document, align: InlineImageAlign): void {
  doc.body?.setAttribute(INLINE_ALIGN_ATTRIBUTE, normalizeInlineAlign(align));
}

/** 移除 body 上的对齐数据属性；插件卸载时调用，避免把设置残留在宿主页面 */
export function clearInlineAlign(doc: Document): void {
  doc.body?.removeAttribute(INLINE_ALIGN_ATTRIBUTE);
}
