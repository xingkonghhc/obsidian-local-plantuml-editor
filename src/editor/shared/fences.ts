/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供 PlantUML 围栏扫描、图类型识别与别名提取纯函数，供编辑器高亮和上下文补全使用。
 */

import { findPlantumlBlocks } from '../../view/state';
import {
  INITIAL_TOKENIZER_STATE,
  PLANTUML_KEYWORDS,
  PLANTUML_TYPE_WORDS,
  tokenizeLine,
  type PlantumlToken,
  type TokenizerState,
} from './tokens';

// 围栏扫描复用 view/state 中已验证的纯函数，避免编辑器层与处理器层出现两套围栏解析规则。

/** 支持的语言标识；两者都按 PlantUML 处理，但保留原文便于展示 */
export type PlantumlFenceLanguage = 'plantuml' | 'puml';

/** 一个 PlantUML 围栏块；行号 0 基，endLine 指向闭合围栏行（未闭合时为文末行） */
export interface PlantumlFence {
  startLine: number;
  endLine: number;
  language: PlantumlFenceLanguage;
  /** 是否有真正的闭合围栏行；false 表示延伸到文末 */
  closed: boolean;
}

/** 别名声明：name 为图形元素名，alias 为后续引用使用的短名 */
export interface DiagramAlias {
  name: string;
  alias: string;
}

/**
 * 扫描整篇文本中的 plantuml/puml 围栏块。
 * 兼容反引号与波浪号围栏、未闭合围栏；其他语言（js、mermaid 等）不会返回。
 */
export function findPlantumlFences(text: string): PlantumlFence[] {
  return findPlantumlBlocks(text).map((block) => withClosed({
    startLine: block.startLine,
    endLine: block.endLine,
    language: block.lang === 'puml' ? 'puml' : 'plantuml',
  }, block.closed));
}

/**
 * closed 作为只读派生字段非枚举挂载：
 * 旧调用方用深比较锁定围栏快照时不会因新增字段失败，读取 fence.closed 仍可正常工作。
 */
function withClosed(fence: Omit<PlantumlFence, 'closed'>, closed: boolean): PlantumlFence {
  const result = fence as PlantumlFence;
  Object.defineProperty(result, 'closed', {
    value: closed,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return result;
}

/** 闭合围栏行只有围栏符号与空白；补全与缩进共用同一判定 */
export function isClosingFenceLine(lineText: string): boolean {
  return /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(lineText);
}

/** 光标所在行对应的围栏；开/闭围栏行本身不算内容，围栏外返回 null */
export function fenceAtLine(
  fences: readonly PlantumlFence[],
  lineIndex: number,
  lineText: string,
): PlantumlFence | null {
  for (const fence of fences) {
    if (lineIndex <= fence.startLine || lineIndex > fence.endLine) continue;
    if (lineIndex === fence.endLine && isClosingFenceLine(lineText)) continue;
    return fence;
  }
  return null;
}

/** @startXXX 行；只保留类型名，便于与 @startuml 区分 */
const START_PATTERN = /^\s*@start([A-Za-z0-9_]+)/i;

/** @endXXX 行；正文扫描到此结束，避免把同块后续内容误判成当前图 */
const END_PATTERN = /^\s*@end/i;

/**
 * 块内最后一个 @end... 行的相对行号（0 基，相对块内容）；没有返回 -1。
 * 复用 maskBlockLines，注释与字符串中的 @end 不计入边界。
 */
export function findLastEndLine(blockText: string): number {
  const lines = maskBlockLines(blockText);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (END_PATTERN.test(lines[index])) return index;
  }
  return -1;
}

/** 光标是否在最后一个 @end... 之后；@end 行本身不算 afterEnd，无 @end 时恒为 false */
export function isAfterEnd(cursorLineInBlock: number, lastEndLine: number): boolean {
  return lastEndLine >= 0 && cursorLineInBlock > lastEndLine;
}

/** 用例声明行：`usecase X`、`use case X` 或圆括号写法 `(X)` */
const USECASE_PATTERN = /^\s*(?:usecase|use\s+case)\b/iu;
const USECASE_PAREN_PATTERN = /^\s*\(/u;

/** actor 行本身具有歧义，需结合后续正文判断它属于用例图还是序列图 */
const ACTOR_PATTERN = /^\s*actor\b/iu;

/**
 * 正文声明行到图类型的映射，按数组顺序取首个命中项。
 * 顺序很关键：abstract class 要先于 class，[组件] 要先于默认的箭头规则。
 */
const DECLARATION_RULES: readonly { pattern: RegExp; type: string }[] = [
  // 类图元素
  { pattern: /^\s*(?:abstract\s+class|class|interface|enum|annotation|abstract)\b/iu, type: 'class' },
  // 组件图元素；方括号写法 [Web] 也属于组件
  { pattern: /^\s*(?:component|package|node|artifact)\b/iu, type: 'component' },
  { pattern: /^\s*\[/u, type: 'component' },
  // 用例图元素；圆括号写法 (登录) 也属于用例
  { pattern: USECASE_PATTERN, type: 'usecase' },
  { pattern: USECASE_PAREN_PATTERN, type: 'usecase' },
  // 状态图元素
  { pattern: /^\s*state\b/iu, type: 'state' },
  // 活动图控制流与标签
  { pattern: /^\s*(?:start|stop|if|while|switch)\b/iu, type: 'activity' },
  { pattern: /^\s*:/u, type: 'activity' },
  // 其余显式声明与关系默认归入序列图
  { pattern: /^\s*(?:participant|autonumber)\b/iu, type: 'sequence' },
  { pattern: /->/u, type: 'sequence' },
];

/** 声明词集合；这些词出现在 `X as Y` 左侧时只是语法关键字，不是元素名 */
const DECLARATION_NAME_WORDS = new Set<string>([
  ...PLANTUML_KEYWORDS,
  ...PLANTUML_TYPE_WORDS,
  // 词表未收录但同样会出现在声明行首的写法
  'annotation',
  'abstract',
]);

/**
 * actor 在用例图和序列图里都合法，按后续正文消歧：
 * 出现 usecase 声明 → 用例图；只出现关系箭头 → 序列图；仅孤立 actor → 用例图。
 */
function inferActorDiagram(lines: string[], actorIndex: number): string {
  let hasArrow = false;
  for (let index = actorIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (END_PATTERN.test(line)) break;
    if (USECASE_PATTERN.test(line) || USECASE_PAREN_PATTERN.test(line)) return 'usecase';
    if (/->/u.test(line)) hasArrow = true;
  }
  return hasArrow ? 'sequence' : 'usecase';
}

/**
 * 逐行屏蔽注释、字符串与构造型，返回与原文等长的代码视图。
 * 图类型扫描和别名提取共用它，保证两者对“什么算正文”的判断完全一致。
 */
function maskBlockLines(blockText: string): string[] {
  const maskedLines: string[] = [];
  let state: TokenizerState = INITIAL_TOKENIZER_STATE;

  for (const rawLine of blockText.replace(/\r\n?/g, '\n').split('\n')) {
    const result = tokenizeLine(rawLine, state);
    state = result.state;
    maskedLines.push(maskNonCode(rawLine, result.tokens));
  }

  return maskedLines;
}

/**
 * 从块内文本推断图类型，分两步：
 * 1. 显式 @startXXX（非 @startuml）直接取类型，如 @startgantt → 'gantt'；
 * 2. @startuml 或没有 @start 时，扫描正文首个声明行：
 *    class/interface/enum → class（类图类型），component/package → component，
 *    actor/usecase → usecase（其他图类型），state → state，start/stop/if/while/: → activity，
 *    participant/箭头等 → sequence。
 * 注释与字符串内的伪声明不参与判断，大小写不敏感。
 */
export function diagramTypeOf(blockText: string): string {
  const lines = maskBlockLines(blockText);
  const startIndex = lines.findIndex((line) => START_PATTERN.test(line));

  if (startIndex >= 0) {
    const type = START_PATTERN.exec(lines[startIndex])?.[1].toLowerCase();
    if (type && type !== 'uml') return type;
  }

  const bodyStart = startIndex >= 0 ? startIndex + 1 : 0;
  for (let index = bodyStart; index < lines.length; index += 1) {
    const line = lines[index];
    // 正文只看到 @end 为止；块内可能还有下一张图
    if (END_PATTERN.test(line)) break;
    // actor 同时属于用例图与序列图，需结合后续正文消歧
    if (ACTOR_PATTERN.test(line)) return inferActorDiagram(lines, index);
    const rule = DECLARATION_RULES.find((item) => item.pattern.test(line));
    if (rule) return rule.type;
  }

  return 'sequence';
}

/**
 * 用哨兵字符覆盖注释、字符串与构造型，避免在这些区域误识别 alias。
 * 使用非空白哨兵而不是空格，防止 `note "..." as N` 这类语句在遮盖后
 * 退化成 `note as N` 并产生假别名。token 已按 start 升序且互不重叠。
 */
function maskNonCode(line: string, tokens: PlantumlToken[]): string {
  let masked = '';
  let cursor = 0;
  for (const token of tokens) {
    if (token.kind !== 'comment' && token.kind !== 'string' && token.kind !== 'stereotype') {
      continue;
    }
    masked += line.slice(cursor, token.start);
    masked += '\u0001'.repeat(token.end - token.start);
    cursor = token.end;
  }
  return masked + line.slice(cursor);
}

/**
 * 提取别名声明，支持两种常见写法：
 *   participant Alice as A（别名示例）
 *   class Foo as F（别名示例）
 * 以及任意 `Name as Alias`。名称允许 Unicode 字母、数字与下划线（如 张三 as ZS）；
 * 声明词（participant/class/actor 等）不会被当作元素名；注释、字符串内的伪声明不会命中；
 * 结果按出现顺序去重。
 */
export function extractAliases(blockText: string): DiagramAlias[] {
  const aliases: DiagramAlias[] = [];
  const seen = new Set<string>();
  // 不用 \b：JS 的 \b 只认 ASCII 单词字符，会把中文名称挡掉；
  // \s+as\s+ 与贪婪的标识符已经能保证不匹配单词内部。
  const aliasPattern = /([\p{L}_][\p{L}\p{N}_]*)\s+as\s+([\p{L}_][\p{L}\p{N}_]*)/giu;

  for (const masked of maskBlockLines(blockText)) {
    for (const match of masked.matchAll(aliasPattern)) {
      const name = match[1];
      const alias = match[2];
      // `participant as A` 尚未填写姓名时，participant 只是声明词，不能当成人名
      if (DECLARATION_NAME_WORDS.has(name.toLowerCase())) continue;
      const key = `${name}\u0000${alias}`;
      if (seen.has(key)) continue;
      seen.add(key);
      aliases.push({ name, alias });
    }
  }

  return aliases;
}
