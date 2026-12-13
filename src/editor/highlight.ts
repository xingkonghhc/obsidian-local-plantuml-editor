/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 用 CodeMirror 6 视口内装饰为 plantuml/puml 围栏提供语法高亮，并支持按设置整体启停。
 */

import {
  Compartment,
  Facet,
  RangeSetBuilder,
  type Extension,
  type StateEffect,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type { Plugin } from 'obsidian';
import type { PlantumlSettings } from '../types';
import { findPlantumlFences } from './fences';
import { installPlantumlHighlightStyles } from './highlight-styles';
import {
  INITIAL_TOKENIZER_STATE,
  tokenizeLine,
  type TokenKind,
  type TokenizerState,
} from './plantuml-tokens';

// 高亮只依赖 CodeMirror 与纯函数分词器；围栏、分词规则与 view/state 保持同一套实现。

/**
 * 设置中语法高亮字段的类型扩展。
 * 用交叉类型补齐开关，避免改动共享设置类型的其他消费方。
 */
export type EditorSettings = PlantumlSettings & { highlightEnabled: boolean };

/** 只有显式 false 才关闭；缺失、旧版本数据或非法值一律视为开启 */
export function isHighlightEnabled(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object') return true;
  return (settings as { highlightEnabled?: unknown }).highlightEnabled !== false;
}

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

/** 预创建 mark 装饰，避免每行重复构造 */
const TOKEN_DECORATIONS: Readonly<Record<TokenKind, Decoration | null>> = {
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

/** 读取当前是否启用高亮的回调；main.ts 注入以读取最新设置，切换后无需重建 ViewPlugin */
const enabledReader = Facet.define<() => boolean, () => boolean>({
  combine: (readers) => readers[0] ?? (() => true),
});

/** 每个编辑器视图的文档缓存；文档对象变化时整体失效 */
interface HighlightCache {
  doc: Text;
  /** 该行是否位于围栏内容中（不含开闭围栏行） */
  isContent: Uint8Array;
  /** 该行是否为所属围栏的第一行内容，块注释状态必须重置 */
  isBlockStart: Uint8Array;
  /** lineStates[i] 为处理完第 i 行后的分词状态，即第 i+1 行的起始状态 */
  lineStates: TokenizerState[];
}

/** 匹配闭合围栏行：只有反引号/波浪号与空白，不含语言标识 */
function isClosingFence(line: string): boolean {
  return /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(line);
}

/** 扫描全文围栏并标记内容行；只处理 plantuml/puml，其他语言围栏保持无装饰 */
function createCache(doc: Text): HighlightCache {
  const cache: HighlightCache = {
    doc,
    isContent: new Uint8Array(doc.lines),
    isBlockStart: new Uint8Array(doc.lines),
    lineStates: [],
  };

  for (const fence of findPlantumlFences(doc.toString())) {
    let last = Math.min(fence.endLine, doc.lines - 1);
    // 闭合围栏行不是 PlantUML 内容；未闭合围栏的最后一行仍是内容
    if (last > fence.startLine && isClosingFence(doc.line(last + 1).text)) last -= 1;
    if (last <= fence.startLine) continue;

    for (let line = fence.startLine + 1; line <= last; line += 1) cache.isContent[line] = 1;
    cache.isBlockStart[fence.startLine + 1] = 1;
  }

  return cache;
}

/** 取某行起始状态；围栏首行与围栏外行一律重置，防止上一块未闭合注释污染下一块 */
function startStateOf(cache: HighlightCache, line: number): TokenizerState {
  if (line === 0 || cache.isBlockStart[line] || !cache.isContent[line]) {
    return INITIAL_TOKENIZER_STATE;
  }
  return cache.lineStates[line - 1] ?? INITIAL_TOKENIZER_STATE;
}

/** 按需推进分词状态到 lastLine；滚动到已缓存区域时不会重复扫描前面的行 */
function ensureStates(doc: Text, cache: HighlightCache, lastLine: number): void {
  while (cache.lineStates.length <= lastLine) {
    const line = cache.lineStates.length;
    const result = tokenizeLine(doc.line(line + 1).text, startStateOf(cache, line));
    cache.lineStates.push(result.state);
  }
}

/** 视口内高亮视图插件；只在 docChanged / viewportChanged 时重建装饰 */
class PlantumlHighlightView {
  decorations: DecorationSet;

  private cache: HighlightCache | null = null;

  constructor(private readonly view: EditorView) {
    this.decorations = this.build();
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged) this.decorations = this.build();
  }

  /** 只为可见行生成 mark 装饰；视口外的行即使已缓存状态也不会产生 DOM 装饰 */
  private build(): DecorationSet {
    const view = this.view;
    if (!view.state.facet(enabledReader)()) return Decoration.none;

    const doc = view.state.doc;
    if (!this.cache || this.cache.doc !== doc) this.cache = createCache(doc);
    const cache = this.cache;

    const ranges = view.visibleRanges;
    if (ranges.length === 0) return Decoration.none;

    const lastLine = doc.lineAt(ranges[ranges.length - 1].to).number - 1;
    ensureStates(doc, cache, lastLine);

    const builder = new RangeSetBuilder<Decoration>();
    let processedLine = -1;
    for (const range of ranges) {
      const first = doc.lineAt(range.from).number - 1;
      const last = doc.lineAt(Math.max(range.from, range.to - 1)).number - 1;
      // 多个可见区可能共用同一行：每条行只处理一次，保证 builder 位置单调递增
      for (let line = Math.max(first, processedLine + 1); line <= last; line += 1) {
        if (!cache.isContent[line]) continue;
        const lineInfo = doc.line(line + 1);
        const { tokens } = tokenizeLine(lineInfo.text, startStateOf(cache, line));
        for (const token of tokens) {
          const decoration = TOKEN_DECORATIONS[token.kind];
          if (!decoration || token.end <= token.start) continue;
          builder.add(lineInfo.from + token.start, lineInfo.from + token.end, decoration);
        }
      }
      processedLine = Math.max(processedLine, last);
    }

    return builder.finish();
  }
}

const highlightViewPlugin = ViewPlugin.fromClass(PlantumlHighlightView, {
  decorations: (value) => value.decorations,
});

/** 默认启用的高亮扩展；未注入开关读取器时始终生效 */
export const plantumlHighlightExtension: Extension = highlightViewPlugin;

/**
 * 创建带开关读取器的高亮扩展。
 * 读取器每次重绘都会调用，因此 main.ts 只需在设置变化时重配 Compartment，
 * 新打开的编辑器也能读到最新设置，不会沿用注册时的旧值。
 */
export function createPlantumlHighlightExtension(
  isEnabled: () => boolean = () => true,
): Extension {
  return [enabledReader.of(isEnabled), highlightViewPlugin];
}

// ---------------------------------------------------------------------------
// 插件装配：注册 Compartment 并在设置变化时重配已打开编辑器
// ---------------------------------------------------------------------------

/** CM6 视图的最小结构；只用于派发 Compartment 重配，避免依赖 Obsidian 内部类型 */
interface HighlightCodeMirror {
  dispatch(spec: { effects: StateEffect<unknown> }): void;
}

/** 每个插件实例一个 Compartment；首帧注册与后续开关共用同一个身份 */
const compartments = new WeakMap<Plugin, Compartment>();

/**
 * 注册语法高亮扩展。
 * 由设置模块在 onload 阶段调用；Compartment 让关闭开关时能整体替换为空扩展。
 */
export function registerPlantumlHighlight(plugin: Plugin): void {
  if (compartments.has(plugin)) return;

  installPlantumlHighlightStyles(plugin);

  const compartment = new Compartment();
  compartments.set(plugin, compartment);

  const host = plugin as Plugin & {
    registerEditorExtension?: (extension: Extension) => void;
  };
  host.registerEditorExtension?.(
    compartment.of(createPlantumlHighlightExtension(() => isHighlightEnabled(plugin.settings))),
  );
}

/** 按最新设置重配已打开编辑器；关闭时注入空扩展，确保 CodeMirror 移除全部装饰 */
export function refreshPlantumlHighlight(plugin: Plugin): void {
  const compartment = compartments.get(plugin);
  if (!compartment) return;

  const extension = isHighlightEnabled(plugin.settings)
    ? createPlantumlHighlightExtension(() => isHighlightEnabled(plugin.settings))
    : [];

  plugin.app.workspace.iterateAllLeaves?.((leaf) => {
    const view = (leaf.view as unknown as { editor?: { cm?: HighlightCodeMirror } }).editor?.cm;
    if (!view) return;
    try {
      view.dispatch({ effects: compartment.reconfigure(extension) });
    } catch {
      // 编辑器已卸载或正在替换：忽略，下一次设置变更会重新同步
    }
  });
}
