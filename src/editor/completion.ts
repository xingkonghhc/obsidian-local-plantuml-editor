/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 实现 plantuml/puml 围栏内的上下文补全源、设置开关与 Compartment 注册，供主程序装配与改配。
 */

import { autocompletion, snippet } from '@codemirror/autocomplete';
import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from '@codemirror/autocomplete';
import { Compartment, type Extension, type Text } from '@codemirror/state';
import type { Plugin } from 'obsidian';
import {
  diagramTypeOf,
  extractAliases,
  findPlantumlFences,
  type PlantumlFence,
} from './fences';
import {
  completionBoost,
  DIRECTIVE_ITEMS,
  GENERAL_COMPLETION_ITEMS,
  SKINPARAM_ITEMS,
  type CompletionItemSpec,
  type DiagramKind,
} from './completion-data';
import {
  INITIAL_TOKENIZER_STATE,
  tokenizeLine,
  type TokenizerState,
} from './plantuml-tokens';

// 补全只依赖 CodeMirror 的 CompletionSource 契约与编辑器文档；
// 围栏、别名与图类型全部复用 fences.ts，避免与高亮/处理器出现第二套解析。

/** 设置中补全相关字段；types.ts 的基础设置不包含编辑器开关，这里用交叉类型补齐 */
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

/** 只有显式 false 才关闭；缺失、旧数据与非法值一律视为开启 */
export function isCompletionEnabled(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object') return true;
  return (settings as { completionEnabled?: unknown }).completionEnabled !== false;
}

/** 自动弹出开关；缺省为 true */
export function isCompletionAuto(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object') return true;
  return (settings as { completionAuto?: unknown }).completionAuto !== false;
}

/** 从插件设置（或任意持久化对象）读出补全开关 */
export function readCompletionSettings(raw: unknown): CompletionSettings {
  return {
    completionEnabled: isCompletionEnabled(raw),
    completionAuto: isCompletionAuto(raw),
  };
}

// ---------------------------------------------------------------------------
// 纯文本上下文判断
// ---------------------------------------------------------------------------

/** 最多返回的候选数 */
const MAX_OPTIONS = 20;

/** 补全前缀允许的字符：标识符、颜色/构造型、指令与连字符 */
const WORD_VALID = /^[#@!\p{L}\p{N}_-]*$/u;
const WORD_TAIL = /[#@!\p{L}\p{N}_-]*$/u;
/** skinparam 行尾：只补参数名 */
const SKINPARAM_TAIL = /^[ \t]*skinparam[ \t]+([\w-]*)$/;
/** `as ` 后补别名；前面必须是标识符边界，避免匹配到 alias 之类的单词内部 */
const AS_TAIL = /(?:^|[^\p{L}\p{N}_])as[ \t]+([\p{L}\p{N}_]*)$/u;

/** 闭合围栏行只有围栏符号与空白；与 highlight.ts 的判断保持一致 */
function isClosingFenceLine(text: string): boolean {
  return /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(text);
}

/** 光标所在行对应的围栏；开/闭围栏行本身不算补全范围 */
function findFenceAtLine(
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

/** 取围栏内文本；行号 0 基，首尾围栏行均排除 */
function blockSource(doc: Text, fence: PlantumlFence): string {
  const parts: string[] = [];
  for (let line = fence.startLine + 1; line <= fence.endLine; line += 1) {
    if (line === fence.endLine && isClosingFenceLine(doc.line(line + 1).text)) break;
    parts.push(doc.line(line + 1).text);
  }
  return parts.join('\n');
}

/** 图类型归一到词表已知的枚举；未知类型按序列图处理 */
function toDiagramKind(raw: string): DiagramKind {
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
function isInsideCommentOrString(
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

// ---------------------------------------------------------------------------
// 候选构造
// ---------------------------------------------------------------------------

/** 大小写不敏感的前缀匹配；空前缀返回全部 */
function matchesPrefix(label: string, lowerQuery: string): boolean {
  return lowerQuery === '' || label.toLowerCase().includes(lowerQuery);
}

/** 词表项 → CodeMirror 候选；带 apply 的片段用 snippet() 插入占位符 */
function optionFromSpec(spec: CompletionItemSpec, diagram: DiagramKind): Completion {
  const boost = completionBoost(spec, diagram);
  if (spec.apply) {
    return {
      label: spec.label,
      type: spec.type,
      detail: spec.detail,
      info: spec.info,
      boost,
      apply: snippet(spec.apply),
    };
  }
  return {
    label: spec.label,
    type: spec.type,
    detail: spec.detail,
    info: spec.info,
    boost,
  };
}

/** 按当前图类型过滤并转换词表项 */
function collectSpecs(
  specs: readonly CompletionItemSpec[],
  diagram: DiagramKind,
  query: string,
): Completion[] {
  const lower = query.toLowerCase();
  const options: Completion[] = [];
  for (const spec of specs) {
    if (!matchesPrefix(spec.label, lower)) continue;
    options.push(optionFromSpec(spec, diagram));
  }
  return options;
}

/** 当前围栏内的别名；不读取其他文件，保证别名建议只来自本文件当前块 */
function collectAliases(blockText: string, query: string): Completion[] {
  const lower = query.toLowerCase();
  const seen = new Set<string>();
  const options: Completion[] = [];
  for (const { name, alias } of extractAliases(blockText)) {
    if (seen.has(alias) || !matchesPrefix(alias, lower)) continue;
    seen.add(alias);
    options.push({
      label: alias,
      type: 'variable',
      detail: name,
      info: `当前文件的别名：${alias} → ${name}`,
      boost: 80,
    });
  }
  return options;
}

/** 合并多组候选并按 label 去重；先出现者优先（别名优先于同名关键字） */
function mergeOptions(groups: readonly Completion[][]): Completion[] {
  const seen = new Set<string>();
  const merged: Completion[] = [];
  for (const group of groups) {
    for (const option of group) {
      if (seen.has(option.label)) continue;
      seen.add(option.label);
      merged.push(option);
    }
  }
  return merged;
}

/** 排序并截断；权重相同保持词表顺序，保证展示稳定 */
function finishResult(from: number, options: Completion[]): CompletionResult | null {
  if (options.length === 0) return null;
  options.sort((left, right) => (right.boost ?? 0) - (left.boost ?? 0));
  return {
    from,
    options: options.slice(0, MAX_OPTIONS),
    validFor: WORD_VALID,
  };
}

// ---------------------------------------------------------------------------
// CompletionSource
// ---------------------------------------------------------------------------

/**
 * 创建 PlantUML 上下文补全源。
 * 只在 plantuml/puml 围栏内容中返回候选；注释与字符串内直接返回 null。
 */
export function createPlantumlCompletionSource(
  getSettings: () => CompletionSettings = () => DEFAULT_COMPLETION_SETTINGS,
): CompletionSource {
  return (context: CompletionContext) => {
    if (!getSettings().completionEnabled) return null;

    const { doc } = context.state;
    const currentLine = doc.lineAt(context.pos);
    const lineIndex = currentLine.number - 1;
    const fence = findFenceAtLine(findPlantumlFences(doc.toString()), lineIndex, currentLine.text);
    if (!fence) return null;

    const prefix = currentLine.text.slice(0, context.pos - currentLine.from);
    if (isInsideCommentOrString(doc, fence, lineIndex, prefix)) return null;

    const blockText = blockSource(doc, fence);
    const diagram = toDiagramKind(diagramTypeOf(blockText));

    // 1. skinparam 后只补参数名
    const skinparam = SKINPARAM_TAIL.exec(prefix);
    if (skinparam) {
      const query = skinparam[1];
      return finishResult(
        context.pos - query.length,
        collectSpecs(SKINPARAM_ITEMS, diagram, query),
      );
    }

    const wordMatch = WORD_TAIL.exec(prefix);
    const word = wordMatch ? wordMatch[0] : '';
    const wordFrom = context.pos - word.length;

    // 2. ! 后只补预处理指令，补全范围包含 !
    if (word.startsWith('!')) {
      return finishResult(wordFrom, collectSpecs(DIRECTIVE_ITEMS, diagram, word));
    }

    // 3. as 后只补当前块的别名
    const asMatch = AS_TAIL.exec(prefix);
    if (asMatch) {
      const query = asMatch[1];
      return finishResult(context.pos - query.length, collectAliases(blockText, query));
    }

    // 4. 空行/空前缀只在显式 Ctrl+Space 时列出全部候选
    if (!word && !context.explicit) return null;

    // 5. 通用：关键字 + 类型 + 片段，已有别名前缀也会命中
    return finishResult(
      wordFrom,
      mergeOptions([
        collectAliases(blockText, word),
        collectSpecs(GENERAL_COMPLETION_ITEMS, diagram, word),
      ]),
    );
  };
}

/** 复用实例：不需要读取设置时可直接交给 autocompletion */
export const plantumlCompletionSource: CompletionSource = createPlantumlCompletionSource();

// ---------------------------------------------------------------------------
// 插件装配：Compartment + autocompletion
// ---------------------------------------------------------------------------

/**
 * 创建补全扩展。
 * activateOnTyping 在创建时读取一次；设置变化由 refreshPlantumlCompletion 重新装配。
 */
export function createPlantumlCompletionExtension(
  getSettings: () => CompletionSettings,
): Extension {
  return autocompletion({
    override: [createPlantumlCompletionSource(getSettings)],
    activateOnTyping: getSettings().completionAuto,
  });
}

/** 每个插件实例一个 Compartment；首帧注册与后续改配共用同一身份 */
const compartments = new WeakMap<Plugin, Compartment>();

/** 按最新设置生成扩展；总开关关闭时返回空扩展，等于不注册补全 */
function extensionFor(plugin: Plugin): Extension {
  const getSettings = (): CompletionSettings => readCompletionSettings(plugin.settings);
  return getSettings().completionEnabled ? createPlantumlCompletionExtension(getSettings) : [];
}

/** CM6 视图的最小结构；只用于派发 Compartment 重配，避免依赖 Obsidian 内部类型 */
interface CompletionCodeMirror {
  dispatch(spec: { effects: unknown }): void;
}

/**
 * 注册补全扩展；由 main.ts 在 onload 阶段调用。
 * 即使当前关闭也会建立 Compartment，保证之后打开开关能热重配。
 */
export function registerPlantumlCompletion(plugin: Plugin): void {
  if (compartments.has(plugin)) return;

  const compartment = new Compartment();
  compartments.set(plugin, compartment);

  const host = plugin as Plugin & {
    registerEditorExtension?: (extension: Extension) => void;
  };
  host.registerEditorExtension?.(compartment.of(extensionFor(plugin)));
}

/** 设置变化后重配已打开编辑器；关闭总开关时注入空扩展，移除自动弹出与 Ctrl+Space */
export function refreshPlantumlCompletion(plugin: Plugin): void {
  const compartment = compartments.get(plugin);
  if (!compartment) return;

  const extension = extensionFor(plugin);
  plugin.app.workspace.iterateAllLeaves?.((leaf) => {
    const view = (leaf.view as unknown as { editor?: { cm?: CompletionCodeMirror } }).editor?.cm;
    if (!view) return;
    try {
      view.dispatch({ effects: compartment.reconfigure(extension) });
    } catch {
      // 编辑器已卸载或正在替换：忽略，下一次设置变更会重新同步
    }
  });
}
