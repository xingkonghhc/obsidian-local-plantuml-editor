/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供类图成员行判定与续行缩进纯函数，供补全门禁与 Enter 缩进共用。
 */

// 本模块只做纯文本判定，不依赖 CodeMirror / Obsidian / DOM，可被 shared 与 feature 共同引用。

/** 成员行：前导空白 + 可见性修饰符 + 非修饰符内容；排除箭头、重复修饰符与空内容 */
const MEMBER_LINE_PATTERN = /^[ \t]*([+\-#~])(?![+\-#~])(?![>])(?=\s*\S)/u;

/**
 * 纯十六进制颜色字面量（#RRGGBB / #RRGGBBAA）。
 * 它们与 protected 修饰符同形，但语义是颜色而不是成员名，必须排除。
 */
const HEX_COLOR_PATTERN = /^[ \t]*#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u;

/** 行首空白；保留空格与 Tab 原样，不做制表符换算 */
const LEADING_WHITESPACE_PATTERN = /^[ \t]*/u;

/**
 * 判断光标前的一行文本是否为类图成员行。
 * 正例：`+name`、`+ name`、`  - foo`、`#id`、`~x`、`\t-name`；
 * 反例：`->`、`-->`、`++`、单独 `+`、普通 `name`、`#FF0000`。
 */
export function isClassMemberLine(textBeforeCursor: string): boolean {
  if (HEX_COLOR_PATTERN.test(textBeforeCursor)) return false;
  return MEMBER_LINE_PATTERN.test(textBeforeCursor);
}

/**
 * 成员行续行缩进：返回该行前导空白（可能是空字符串）；非成员行返回 null。
 * 只取缩进、不插入列表标记，保证 Enter 续行不会多缩进。
 */
export function memberContinuationIndent(textBeforeCursor: string): string | null {
  if (!isClassMemberLine(textBeforeCursor)) return null;
  return LEADING_WHITESPACE_PATTERN.exec(textBeforeCursor)?.[0] ?? '';
}
