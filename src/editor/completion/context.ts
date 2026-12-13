/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 判断光标所处的围栏、图类型与注释/字符串屏蔽状态，为补全源提供纯文本上下文。
 */

import type { Text } from '@codemirror/state';
import {
  diagramTypeOf,
  fenceAtLine,
  findLastEndLine,
  findPlantumlFences,
  isAfterEnd,
  isClosingFenceLine,
  type PlantumlFence,
} from '../shared/fences';
import {
  INITIAL_TOKENIZER_STATE,
  tokenizeLine,
  type TokenizerState,
} from '../shared/tokens';
import type { DiagramKind } from './data';

// 本模块只做“光标是否可补全”的判断，不构造候选、不读设置。

// 兼容旧导出名：围栏判定已上移到 shared/fences，补全与缩进共用同一实现。
export { isClosingFenceLine, fenceAtLine as findFenceAtLine };

/** 取围栏内文本；行号 0 基，首尾围栏行均排除 */
export function blockSource(doc: Text, fence: PlantumlFence): string {
  const parts: string[] = [];
  for (let line = fence.startLine + 1; line <= fence.endLine; line += 1) {
    if (line === fence.endLine && isClosingFenceLine(doc.line(line + 1).text)) break;
    parts.push(doc.line(line + 1).text);
  }
  return parts.join('\n');
}

/** 图类型归一到词表已知的枚举；未知类型按序列图处理 */
export function toDiagramKind(raw: string): DiagramKind {
  switch (raw) {
    case 'class':
    case 'activity':
    case 'state':
    case 'component':
    case 'gantt':
    case 'mindmap':
    case 'sequence':
      return raw;
    default:
      return 'sequence';
  }
}

/** 光标所在行起始处的分词状态；进入围栏第一行时重置，避免上一块注释污染 */
function tokenizerStateAt(
  doc: Text,
  fence: PlantumlFence,
  lineIndex: number,
): TokenizerState {
  let state: TokenizerState = INITIAL_TOKENIZER_STATE;
  for (let line = fence.startLine + 1; line < lineIndex; line += 1) {
    state = tokenizeLine(doc.line(line + 1).text, state).state;
  }
  return state;
}

/** 判断字符串 token 是否在光标前已经闭合；未闭合才算“在字符串内” */
function isClosedString(text: string, token: { start: number; end: number }): boolean {
  if (token.end - token.start < 2) return false;
  if (text[token.end - 1] !== '"') return false;
  // 结尾引号若被奇数个反斜杠转义，则字符串仍未闭合
  let backslashes = 0;
  for (let index = token.end - 2; index > token.start && text[index] === '\\'; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

/** 注释或字符串内不补全；块注释可能从上一行延续 */
export function isInsideCommentOrString(
  doc: Text,
  fence: PlantumlFence,
  lineIndex: number,
  prefix: string,
): boolean {
  const state = tokenizerStateAt(doc, fence, lineIndex);
  const result = tokenizeLine(prefix, state);
  if (result.state.inBlockComment) return true;

  for (const token of result.tokens) {
    if (token.kind === 'comment' && token.end >= prefix.length) return true;
    if (token.kind === 'string' && token.end >= prefix.length && !isClosedString(prefix, token)) {
      return true;
    }
  }
  return false;
}

/** 光标所在围栏的解析结果；围栏外或屏蔽区不会返回该结构 */
export interface CompletionContextInfo {
  fence: PlantumlFence;
  /** 光标所在行从行首到光标的文本，供补全源计算前缀与替换范围 */
  prefix: string;
  blockText: string;
  diagram: DiagramKind;
  /** 围栏是否有真正的闭合行；false 表示延伸到文末 */
  closed: boolean;
  /** 光标是否位于块内最后一个 @end... 之后 */
  afterEnd: boolean;
}

/**
 * 一次性解析光标上下文；围栏外、开闭围栏行、其他语言围栏或注释/字符串内返回 null。
 * 返回值额外携带 closed/afterEnd，供补全源在自动弹出时做边界守卫。
 */
export function probeCompletionContext(
  doc: Text,
  pos: number,
): CompletionContextInfo | null {
  const currentLine = doc.lineAt(pos);
  const lineIndex = currentLine.number - 1;
  const fence = fenceAtLine(findPlantumlFences(doc.toString()), lineIndex, currentLine.text);
  if (!fence) return null;

  const prefix = currentLine.text.slice(0, pos - currentLine.from);
  if (isInsideCommentOrString(doc, fence, lineIndex, prefix)) return null;

  const blockText = blockSource(doc, fence);
  // 光标相对块内容首行的 0 基行号：开围栏行之后的第一行是 0。
  const cursorLineInBlock = lineIndex - fence.startLine - 1;
  return {
    fence,
    prefix,
    blockText,
    diagram: toDiagramKind(diagramTypeOf(blockText)),
    closed: fence.closed,
    afterEnd: isAfterEnd(cursorLineInBlock, findLastEndLine(blockText)),
  };
}

/** 兼容入口；语义与 probeCompletionContext 一致 */
export function resolveCompletionContext(
  doc: Text,
  pos: number,
): CompletionContextInfo | null {
  return probeCompletionContext(doc, pos);
}
