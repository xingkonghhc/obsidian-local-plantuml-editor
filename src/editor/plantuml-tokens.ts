/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供 PlantUML 行级分词纯函数、各类 token 定义与中文标签映射，供语法高亮和上下文补全复用。
 */

// 本模块只做字符串扫描，不依赖 CodeMirror / Obsidian，便于直接单测。

/** token 类别；plain 用于未命中任何语法结构的标识符与标点 */
export type TokenKind =
  | 'keyword'
  | 'directive'
  | 'type'
  | 'arrow'
  | 'string'
  | 'comment'
  | 'number'
  | 'stereotype'
  | 'plain';

/** 单行内的一个 token；start/end 为 UTF-16 下标，左闭右开 */
export interface PlantumlToken {
  start: number;
  end: number;
  kind: TokenKind;
}

/**
 * 行间分词状态。
 * PlantUML 只有块注释会跨行，因此状态只需记录是否仍在块注释内。
 */
export interface TokenizerState {
  /** 上一行结束时是否处于 /' ... '/ 块注释中 */
  inBlockComment: boolean;
}

/** tokenizeLine 的返回：本行 token 列表 + 供下一行传入的新状态 */
export interface TokenizeLineResult {
  tokens: PlantumlToken[];
  state: TokenizerState;
}

/** 初始状态；调用方可直接复用，tokenizeLine 不会修改它 */
export const INITIAL_TOKENIZER_STATE: TokenizerState = { inBlockComment: false };

/** 每类 token 的中文标签；补全候选说明与文档共用，避免各处硬编码 */
export const TOKEN_KIND_LABELS: Readonly<Record<TokenKind, string>> = {
  keyword: '关键字',
  directive: '预处理指令',
  type: '类型',
  arrow: '箭头',
  string: '字符串',
  comment: '注释',
  number: '数字或颜色',
  stereotype: '构造型',
  plain: '普通文本',
};

// ---------------------------------------------------------------------------
// 词表：保持小写，匹配时对原文做 toLowerCase
// ---------------------------------------------------------------------------

/** 语句/控制流关键字；元素声明词一并归入此类 */
export const PLANTUML_KEYWORDS: readonly string[] = [
  // 声明与关系
  'participant', 'actor', 'class', 'interface', 'enum', 'package', 'namespace', 'note',
  'as', 'is', 'of', 'and', 'or', 'not', 'on', 'together', 'hide', 'show', 'remove', 'restore',
  // 序列图/通用控制流
  'alt', 'else', 'end', 'loop', 'opt', 'par', 'break', 'critical', 'group', 'ref',
  'activate', 'deactivate', 'destroy', 'create', 'return', 'autonumber', 'box', 'newpage',
  'title', 'caption', 'header', 'footer', 'legend', 'scale', 'skinparam',
  'left', 'right', 'top', 'bottom', 'over', 'up', 'down', 'order',
  // 活动图
  'start', 'stop', 'if', 'then', 'elseif', 'while', 'endwhile', 'fork', 'split', 'detach',
  'kill', 'repeat', 'backward', 'label', 'goto',
  // 其他常见指令词
  'allow_mixing', 'allowmixing', 'mainframe', 'sprite', 'style', 'page', 'sequence',
];

/** 类型/声明词：元素类型词与常见字段类型 */
export const PLANTUML_TYPE_WORDS: readonly string[] = [
  // 元素类型词
  'boundary', 'control', 'entity', 'database', 'collections', 'queue', 'component', 'artifact',
  'card', 'cloud', 'file', 'folder', 'frame', 'hexagon', 'node', 'rectangle', 'stack', 'storage',
  'usecase', 'agent', 'state', 'object', 'map', 'json', 'diamond', 'circle', 'person', 'container',
  // 常见字段类型
  'string', 'int', 'integer', 'boolean', 'bool', 'float', 'double', 'long', 'char', 'byte',
  'date', 'datetime', 'time', 'void', 'any', 'number', 'decimal', 'uuid', 'list', 'array', 'set',
];

/** 以 ! 开头的预处理器命令；@startXXX / @endXXX 由扫描器按前缀识别 */
export const PLANTUML_DIRECTIVES: readonly string[] = [
  '!include', '!include_many', '!include_once', '!includesub', '!define', '!undef',
  '!if', '!ifdef', '!ifndef', '!else', '!elseif', '!endif', '!pragma', '!theme', '!import',
  '!procedure', '!endprocedure', '!function', '!endfunction', '!while', '!endwhile',
  '!foreach', '!endforeach', '!return', '!option', '!prefix', '!suffix', '!startsub',
  '!endsub', '!unquoted', '!split', '!log', '!dump', '!assert', '!error', '!feature',
];

const KEYWORD_SET = new Set(PLANTUML_KEYWORDS);
const TYPE_SET = new Set(PLANTUML_TYPE_WORDS);
const DIRECTIVE_SET = new Set(PLANTUML_DIRECTIVES.map((word) => word.slice(1).toLowerCase()));

/** 标识符：允许 Unicode 字母与数字，覆盖中文参与者名 */
const WORD_PATTERN = /^[\p{L}_][\p{L}\p{N}_]*/u;

/**
 * 箭头候选，按“长前缀优先”排列，避免 --> 被拆成 -- + >。
 * 支持 PlantUML 常见关系符、异步箭头与 -[#color]-> 着色箭头。
 */
const ARROW_PATTERN = new RegExp(
  '^(?:'
    + [
      '<\\|--\\|>',
      '<\\|--', '<\\|\\.\\.',
      '--\\|>', '\\.\\.\\|>',
      '<<--', '<<-',
      '<-->', '<->', '<--', '<\\.\\.',
      'x<-', 'o<-', '<-x', '<-o', '<-',
      '-->', '->>', '->x', '->o', '->',
      'x->', 'o->',
      '\\*--', '\\*\\.\\.', '--\\*', '\\.\\.\\*',
      'o--', 'o\\.\\.', '--o', '\\.\\.o',
      '\\.\\.>',
      '-\\[[^\\]]*\\]-[->.]*',
      '-\\[[^\\]]*\\]',
      '--', '\\.\\.',
    ].join('|')
    + ')',
);

/** 扫描器返回：命中的 token，以及是否需要把块注释状态延续到下一行 */
interface ScanHit {
  token: PlantumlToken;
  opensBlockComment?: boolean;
}

/** 构造一个 token；集中在这里方便检查左闭右开约定 */
function makeToken(start: number, end: number, kind: TokenKind): PlantumlToken {
  return { start, end, kind };
}

/**
 * 从 start 位置尝试识别一个语法结构。
 * 返回 null 表示当前字符应并入 plain，由调用方继续向后累积。
 */
function scanAt(text: string, start: number): ScanHit | null {
  const rest = text.slice(start);
  const char = text[start];

  // 1. 块注释优先于单行注释：/' ... '/
  if (rest.startsWith("/'")) {
    const close = text.indexOf("'/", start + 2);
    if (close === -1) {
      return { token: makeToken(start, text.length, 'comment'), opensBlockComment: true };
    }
    return { token: makeToken(start, close + 2, 'comment') };
  }

  // 2. 单行注释：' 到行尾
  if (char === "'") {
    return { token: makeToken(start, text.length, 'comment') };
  }

  // 3. 字符串："..."；支持 \" 转义，未闭合时延续到行尾
  if (char === '"') {
    let cursor = start + 1;
    while (cursor < text.length) {
      if (text[cursor] === '\\') {
        cursor += 2;
        continue;
      }
      if (text[cursor] === '"') {
        cursor += 1;
        break;
      }
      cursor += 1;
    }
    return { token: makeToken(start, Math.min(cursor, text.length), 'string') };
  }

  // 4. 构造型：<<...>>；没有闭合时留给箭头规则（如 <<--）
  if (rest.startsWith('<<')) {
    const close = text.indexOf('>>', start + 2);
    if (close !== -1) return { token: makeToken(start, close + 2, 'stereotype') };
  }

  // 5. @startXXX / @endXXX
  if (char === '@') {
    const match = /^@(?:start|end)[A-Za-z0-9_]*/i.exec(rest);
    if (match) return { token: makeToken(start, start + match[0].length, 'directive') };
  }

  // 6. !include / !define 等预处理器命令
  if (char === '!') {
    const match = /^![A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (match && DIRECTIVE_SET.has(match[0].slice(1).toLowerCase())) {
      return { token: makeToken(start, start + match[0].length, 'directive') };
    }
  }

  // 7. 箭头；必须在颜色之前，保证 -[#red]-> 整体是一个 arrow
  const arrow = ARROW_PATTERN.exec(rest);
  if (arrow) return { token: makeToken(start, start + arrow[0].length, 'arrow') };

  // 8. 颜色：#red、#AABBCC、#FF0000-FF0000
  if (char === '#') {
    const match = /^#[0-9A-Za-z_-]+/.exec(rest);
    if (match) return { token: makeToken(start, start + match[0].length, 'number') };
  }

  // 9. 数字；避免把 1st 这类标识符开头的数字拆开
  if (char >= '0' && char <= '9') {
    const match = /^\d+(?:\.\d+)?/.exec(rest);
    if (match) {
      const end = start + match[0].length;
      const next = text[end];
      if (!next || !/[A-Za-z_]/.test(next)) return { token: makeToken(start, end, 'number') };
    }
  }

  // 10. 标识符：关键字 / 类型词 / 普通文本
  const word = WORD_PATTERN.exec(rest);
  if (word) {
    const value = word[0].toLowerCase();
    const kind: TokenKind = KEYWORD_SET.has(value)
      ? 'keyword'
      : TYPE_SET.has(value)
        ? 'type'
        : 'plain';
    return { token: makeToken(start, start + word[0].length, kind) };
  }

  return null;
}

/**
 * 对单行文本分词。
 * 调用方按行循环，把上次返回的 state 原样传给下一行，即可让块注释跨行延续；
 * 进入新的代码块时应从 INITIAL_TOKENIZER_STATE 重新开始，避免上一块未闭合注释污染下一块。
 * 返回的 token 互不重叠、按 start 升序；空白不产生 token。
 */
export function tokenizeLine(
  text: string,
  state: TokenizerState = INITIAL_TOKENIZER_STATE,
): TokenizeLineResult {
  const tokens: PlantumlToken[] = [];
  let inBlockComment = state.inBlockComment;
  let index = 0;

  // 上一行遗留的块注释：本行开头到 '/ 为止都算注释
  if (inBlockComment) {
    if (text.length === 0) return { tokens, state: { inBlockComment: true } };
    const close = text.indexOf("'/");
    if (close === -1) {
      tokens.push(makeToken(0, text.length, 'comment'));
      return { tokens, state: { inBlockComment: true } };
    }
    tokens.push(makeToken(0, close + 2, 'comment'));
    inBlockComment = false;
    index = close + 2;
  }

  // plain 需要按连续非空白片段合并，空白会切断 plain
  let plainStart = -1;
  const flushPlain = (end: number): void => {
    if (plainStart >= 0 && end > plainStart) {
      tokens.push(makeToken(plainStart, end, 'plain'));
    }
    plainStart = -1;
  };

  while (index < text.length) {
    const char = text[index];
    if (/\s/.test(char)) {
      flushPlain(index);
      index += 1;
      continue;
    }

    const hit = scanAt(text, index);
    if (!hit) {
      if (plainStart < 0) plainStart = index;
      index += 1;
      continue;
    }

    flushPlain(index);
    tokens.push(hit.token);
    index = hit.token.end;

    if (hit.opensBlockComment) {
      inBlockComment = true;
      break;
    }
  }
  flushPlain(text.length);

  return { tokens, state: { inBlockComment } };
}
