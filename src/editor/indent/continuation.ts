/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 实现成员行 Enter 续行缩进键位：只在单光标、围栏内容行与成员行命中时插入换行与前导缩进。
 */

import { Prec, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import { fenceAtLine, findPlantumlFences } from '../shared/fences';
import { memberContinuationIndent } from '../shared/member';

// Enter 键位必须压过补全默认键位与宿主 Markdown 列表/标题续行，否则成员行会被多缩进。

/**
 * 纯判定：光标在成员行行尾时返回续行变更，其余情况返回 null。
 * 不插入列表标记、不做 Tab/空格换算，也不改动当前行内容。
 */
export function resolveMemberContinuation(state: EditorState): TransactionSpec | null {
  const selection = state.selection;
  // 多光标或存在选区时交回默认行为，避免一次 Enter 改动多处内容
  if (selection.ranges.length !== 1 || !selection.main.empty) return null;

  const pos = selection.main.from;
  const line = state.doc.lineAt(pos);
  // 行中回车会拆行，缩进语义不明确；只在行尾接管
  if (pos !== line.to) return null;

  const fence = fenceAtLine(findPlantumlFences(state.doc.toString()), line.number - 1, line.text);
  if (!fence) return null;

  const indent = memberContinuationIndent(line.text);
  if (indent === null) return null;

  return {
    changes: { from: pos, to: pos, insert: `\n${indent}` },
    selection: { anchor: pos + 1 + indent.length },
  };
}

/** 组合态判定；由 feature 注入，默认视为未组合 */
export type IndentBlocked = (view: EditorView) => boolean;

/** Enter 键位：命中成员行时插入换行与前导缩进，否则返回 false 交回默认键位 */
function continueMemberLine(view: EditorView, isBlocked: IndentBlocked): boolean {
  // 组合输入期间绝不消费 Enter，也不 dispatch 缩进事务。
  if (isBlocked(view)) return false;
  const spec = resolveMemberContinuation(view.state);
  if (!spec) return false;
  view.dispatch(spec);
  return true;
}

/** 创建 Enter 缩进扩展；Prec.highest 保证优先于补全与宿主 Markdown 键位 */
export function createPlantumlIndentExtension(
  isBlocked: IndentBlocked = () => false,
): Extension {
  return Prec.highest(keymap.of([{
    key: 'Enter',
    run: (view) => continueMemberLine(view, isBlocked),
  }]));
}
