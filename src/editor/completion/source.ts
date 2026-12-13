/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 组合 PlantUML 补全候选：上下文判定、按图类型加权、去重排序与截断。
 */

import { snippet } from '@codemirror/autocomplete';
import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from '@codemirror/autocomplete';
import { extractAliases } from '../shared/fences';
import { isClassMemberLine } from '../shared/member';
import {
  completionBoost,
  DIRECTIVE_ITEMS,
  GENERAL_COMPLETION_ITEMS,
  SKINPARAM_ITEMS,
  type CompletionItemSpec,
  type DiagramKind,
} from './data';
import { debug, setLastCompletion } from '../../diagnostics/logger';
import { isAnyComposing, isViewComposing } from '../composition';
import { probeCompletionContext } from './context';

// 补全源每次被调用都读取最新运行时设置，避免沿用注册时的旧开关。

/** 补全运行时设置；与 EditorSettings['completion'] 结构一致 */
export interface CompletionRuntimeSettings {
  /** 总开关；false 时任何上下文都返回 null */
  enabled: boolean;
  /** false 时仅显式触发（Ctrl+Space）返回候选 */
  autoPopup: boolean;
}

/** 运行时设置读取器；registry 注入，用于读取最新设置快照 */
export type CompletionSettingsReader = () => CompletionRuntimeSettings;

/** 最多返回的候选数 */
const MAX_OPTIONS = 20;

/** 补全前缀允许的字符：标识符、颜色/构造型、指令与连字符 */
const WORD_VALID = /^[#@!\p{L}\p{N}_-]*$/u;
const WORD_TAIL = /[#@!\p{L}\p{N}_-]*$/u;
/** skinparam 行尾：只补参数名 */
const SKINPARAM_TAIL = /^[ \t]*skinparam[ \t]+([\w-]*)$/;
/** `as ` 后补别名；前面必须是标识符边界，避免匹配到 alias 之类的单词内部 */
const AS_TAIL = /(?:^|[^\p{L}\p{N}_])as[ \t]+([\p{L}\p{N}_]*)$/u;

/** 大小写不敏感的前缀匹配；空前缀返回全部 */
function matchesPrefix(label: string, lowerQuery: string): boolean {
  return lowerQuery === '' || label.toLowerCase().startsWith(lowerQuery);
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

/**
 * 创建 PlantUML 上下文补全源。
 * 只在 plantuml/puml 围栏内容中返回候选；组合输入、未闭合围栏与 @end 之后的正文自动返回 null。
 * 「自动弹出 / 仅 Ctrl+Space」由 autoPopup 与 context.explicit 共同决定，
 * 因此扩展可以固定 activateOnTyping，行为仍随设置实时变化。
 */
export function createCompletionSource(
  getSettings: CompletionSettingsReader,
): CompletionSource {
  return (context: CompletionContext) => {
    const startedAt = Date.now();
    const settings = getSettings();
    const base = {
      explicit: context.explicit,
      autoPopup: settings.autoPopup,
      enabled: settings.enabled,
    };
    const probe = (guard: string, extra: Record<string, unknown> = {}): void => {
      debug('completion:probe', {
        ...base,
        ...extra,
        guard,
        ms: Date.now() - startedAt,
      });
    };

    if (!settings.enabled) {
      probe('disabled');
      return null;
    }
    if (!settings.autoPopup && !context.explicit) {
      probe('manual');
      return null;
    }

    // 组合态是硬门禁：显式 Ctrl+Space 也不能在输入法组合期间打开弹窗。
    if (isViewComposing(context.view) || (!context.view && isAnyComposing())) {
      probe('composing');
      return null;
    }

    const resolved = probeCompletionContext(context.state.doc, context.pos);
    if (!resolved) {
      probe('context-null');
      return null;
    }
    const { prefix, blockText, diagram, closed, afterEnd } = resolved;
    const boundary = {
      closed,
      afterEnd,
      fence: closed ? 'closed' : 'unclosed',
      diagram,
      prefixLen: prefix.length,
      blockLines: blockText ? blockText.split('\n').length : 0,
    };

    // 自动弹出只在闭合围栏内、且尚未越过最后一个 @end 时生效；显式触发仍放行这两个软门禁。
    if (!context.explicit) {
      if (!closed) {
        probe('unclosed', boundary);
        return null;
      }
      if (afterEnd) {
        probe('after-end', boundary);
        return null;
      }
      // 成员行（+ - # ~）不做自动弹出，避免 +name 命中 namespace 等通用候选；
      // 显式 Ctrl+Space 仍放行，保留手动补全能力。
      if (isClassMemberLine(prefix)) {
        probe('member', boundary);
        return null;
      }
    }

    const finalize = (from: number, options: Completion[]): CompletionResult | null => {
      const result = finishResult(from, options);
      probe(result ? 'none' : 'empty', boundary);
      if (!result) return null;
      setLastCompletion(result.options.map((option) => option.label));
      debug('completion:result', {
        count: result.options.length,
        fromDelta: context.pos - result.from,
        truncated: result.options.length >= MAX_OPTIONS,
        guard: 'none',
        ms: Date.now() - startedAt,
      });
      return result;
    };

    // 1. skinparam 后只补参数名
    const skinparam = SKINPARAM_TAIL.exec(prefix);
    if (skinparam) {
      const query = skinparam[1];
      return finalize(context.pos - query.length, collectSpecs(SKINPARAM_ITEMS, diagram, query));
    }

    const wordMatch = WORD_TAIL.exec(prefix);
    const word = wordMatch ? wordMatch[0] : '';
    const wordFrom = context.pos - word.length;

    // 2. ! 后只补预处理指令，补全范围包含 !
    if (word.startsWith('!')) {
      return finalize(wordFrom, collectSpecs(DIRECTIVE_ITEMS, diagram, word));
    }

    // 3. as 后只补当前块的别名
    const asMatch = AS_TAIL.exec(prefix);
    if (asMatch) {
      const query = asMatch[1];
      return finalize(context.pos - query.length, collectAliases(blockText, query));
    }

    // 4. 空行/空前缀只在显式 Ctrl+Space 时列出全部候选
    if (!word && !context.explicit) {
      probe('empty', boundary);
      return null;
    }

    // 5. 通用：关键字 + 类型 + 片段，已有别名前缀也会命中
    return finalize(
      wordFrom,
      mergeOptions([
        collectAliases(blockText, word),
        collectSpecs(GENERAL_COMPLETION_ITEMS, diagram, word),
      ]),
    );
  };
}

/** 复用实例：不需要读取设置时可直接交给 autocompletion */
export const plantumlCompletionSource: CompletionSource = createCompletionSource(
  () => ({ enabled: true, autoPopup: true }),
);
