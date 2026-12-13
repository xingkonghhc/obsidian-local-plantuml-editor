/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 维护 token 类别到 CSS 类名与 CodeMirror mark 装饰的映射表。
 */

import { Decoration } from '@codemirror/view';
import type { TokenKind } from '../shared/tokens';

// 本模块只做“类别 → 装饰”的静态映射，不涉及视口计算或分词状态。

/** token 类别 → CSS 类名；plain 不产生装饰 */
export const HIGHLIGHT_CLASSES: Readonly<Record<Exclude<TokenKind, 'plain'>, string>> = {
  keyword: 'plantuml-hl-keyword',
  directive: 'plantuml-hl-directive',
  type: 'plantuml-hl-type',
  arrow: 'plantuml-hl-arrow',
  string: 'plantuml-hl-string',
  comment: 'plantuml-hl-comment',
  number: 'plantuml-hl-number',
  stereotype: 'plantuml-hl-stereotype',
};

/** 预创建 mark 装饰，避免每行重复构造；plain 显式映射为 null */
export const TOKEN_DECORATIONS: Readonly<Record<TokenKind, Decoration | null>> = {
  keyword: Decoration.mark({ class: HIGHLIGHT_CLASSES.keyword }),
  directive: Decoration.mark({ class: HIGHLIGHT_CLASSES.directive }),
  type: Decoration.mark({ class: HIGHLIGHT_CLASSES.type }),
  arrow: Decoration.mark({ class: HIGHLIGHT_CLASSES.arrow }),
  string: Decoration.mark({ class: HIGHLIGHT_CLASSES.string }),
  comment: Decoration.mark({ class: HIGHLIGHT_CLASSES.comment }),
  number: Decoration.mark({ class: HIGHLIGHT_CLASSES.number }),
  stereotype: Decoration.mark({ class: HIGHLIGHT_CLASSES.stereotype }),
  plain: null,
};
