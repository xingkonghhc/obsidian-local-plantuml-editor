/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 定义按图类型分组的 PlantUML 补全词表，覆盖关键字、类型、常用片段、skinparam 参数与预处理器指令。
 */

import {
  PLANTUML_DIRECTIVES,
  PLANTUML_KEYWORDS,
  PLANTUML_TYPE_WORDS,
} from './plantuml-tokens';

// 词表复用 plantuml-tokens 的关键字/类型/指令集合，避免编辑器里有第二套 PlantUML 词汇。
// 本模块只描述“补什么”，不做任何 CodeMirror 或编辑器状态判断。

/** 图类型；common 表示所有图都适用的通用词条 */
export type DiagramKind =
  | 'sequence'
  | 'class'
  | 'activity'
  | 'state'
  | 'component'
  | 'gantt'
  | 'mindmap'
  | 'common';

/** 词表分组；补全源据此决定不同行上下文只展示哪一组 */
export type CompletionCategory = 'keyword' | 'type' | 'snippet' | 'skinparam' | 'directive';

/** 一个补全词条；补全源把它转换成 @codemirror/autocomplete 的 Completion */
export interface CompletionItemSpec {
  /** 展示并参与匹配的文本 */
  label: string;
  /** CodeMirror 图标类型（keyword/type/text/variable 等） */
  type: string;
  /** 列表行右侧的简短说明 */
  detail: string;
  /** 选中后在信息面板展示的中文说明 */
  info: string;
  /** 基础排序权重；图类型匹配时另加 completionBoost */
  boost: number;
  /** snippet 模板；缺省表示直接插入 label */
  apply?: string;
  category: CompletionCategory;
  /** 适用图类型；包含 common 表示所有图 */
  diagrams: readonly DiagramKind[];
}

const COMMON: readonly DiagramKind[] = ['common'];
const SEQUENCE: readonly DiagramKind[] = ['sequence'];
const CLASS: readonly DiagramKind[] = ['class'];
const ACTIVITY: readonly DiagramKind[] = ['activity'];

/**
 * 关键字 → 图类型。未列出的词条按通用处理；
 * 同一个词可属于多张图（如 database 既用于序列图也用于组件图）。
 */
const KEYWORD_DIAGRAMS: Readonly<Record<string, readonly DiagramKind[]>> = {
  participant: SEQUENCE,
  actor: ['sequence', 'component'],
  boundary: ['sequence', 'component'],
  control: ['sequence', 'component'],
  entity: ['sequence', 'component'],
  database: ['sequence', 'component'],
  collections: SEQUENCE,
  queue: ['sequence', 'component'],
  alt: ['sequence', 'activity'],
  else: ['sequence', 'activity'],
  opt: SEQUENCE,
  loop: ['sequence', 'activity'],
  par: SEQUENCE,
  break: ['sequence', 'activity'],
  critical: SEQUENCE,
  group: SEQUENCE,
  ref: SEQUENCE,
  activate: SEQUENCE,
  deactivate: SEQUENCE,
  destroy: SEQUENCE,
  create: SEQUENCE,
  return: SEQUENCE,
  autonumber: SEQUENCE,
  box: SEQUENCE,
  newpage: SEQUENCE,
  class: CLASS,
  interface: CLASS,
  enum: CLASS,
  package: ['class', 'component'],
  namespace: ['class', 'component'],
  start: ACTIVITY,
  stop: ACTIVITY,
  if: ACTIVITY,
  then: ACTIVITY,
  elseif: ACTIVITY,
  while: ACTIVITY,
  endwhile: ACTIVITY,
  fork: ACTIVITY,
  split: ACTIVITY,
  detach: ACTIVITY,
  kill: ACTIVITY,
  repeat: ACTIVITY,
  backward: ACTIVITY,
  label: ACTIVITY,
  goto: ACTIVITY,
  state: ['state'],
};

/** 类型/声明词 → 图类型；未列出的字段类型默认服务类图 */
const TYPE_DIAGRAMS: Readonly<Record<string, readonly DiagramKind[]>> = {
  boundary: ['sequence', 'component'],
  control: ['sequence', 'component'],
  entity: ['sequence', 'component'],
  database: ['sequence', 'component'],
  collections: SEQUENCE,
  queue: ['sequence', 'component'],
  component: ['component'],
  artifact: ['component'],
  node: ['component', 'state'],
  folder: ['component'],
  frame: ['component'],
  cloud: ['component'],
  card: ['component'],
  file: ['component'],
  rectangle: ['component'],
  stack: ['component'],
  storage: ['component'],
  usecase: ['component'],
  agent: ['component'],
  hexagon: ['component'],
  person: ['component'],
  container: ['component'],
  state: ['state'],
  object: ['class', 'state'],
  map: CLASS,
  json: CLASS,
  diamond: ['activity', 'state'],
  circle: ['activity'],
};

/** 关键字词条：来自分词器的关键字集合，继承同一份语法定义 */
export const KEYWORD_ITEMS: readonly CompletionItemSpec[] = PLANTUML_KEYWORDS.map((label) => ({
  label,
  type: 'keyword',
  detail: '关键字',
  info: `PlantUML 关键字：${label}`,
  boost: 20,
  category: 'keyword' as const,
  diagrams: KEYWORD_DIAGRAMS[label] ?? COMMON,
}));

/** 类型/声明词条：元素类型词与常见字段类型 */
export const TYPE_ITEMS: readonly CompletionItemSpec[] = PLANTUML_TYPE_WORDS.map((label) => ({
  label,
  type: 'type',
  detail: '类型/声明',
  info: `PlantUML 类型或声明词：${label}`,
  boost: 10,
  category: 'type' as const,
  diagrams: TYPE_DIAGRAMS[label] ?? CLASS,
}));

/** 常用片段；apply 为 CodeMirror snippet 模板，${} 为可跳转的占位符 */
export const SNIPPET_ITEMS: readonly CompletionItemSpec[] = [
  {
    label: '@startuml 包裹',
    type: 'text',
    detail: '片段',
    info: '用 @startuml / @enduml 包裹整张图；围栏内可省略，但完整写法更清晰。',
    boost: 30,
    apply: '@startuml\n${}\n@enduml',
    category: 'snippet',
    diagrams: COMMON,
  },
  {
    label: 'participant as',
    type: 'text',
    detail: '片段',
    info: '声明参与者并指定别名，例如 participant Alice as A。',
    boost: 30,
    apply: 'participant ${1:Alice} as ${2:A}',
    category: 'snippet',
    diagrams: SEQUENCE,
  },
  {
    label: 'actor as',
    type: 'text',
    detail: '片段',
    info: '声明角色并指定别名，例如 actor 用户 as U。',
    boost: 30,
    apply: 'actor ${1:用户} as ${2:U}',
    category: 'snippet',
    diagrams: ['sequence', 'component'],
  },
  {
    label: 'class 代码块',
    type: 'text',
    detail: '片段',
    info: '声明类并展开成员代码块。',
    boost: 30,
    apply: 'class ${1:Name} \\{\n\t${}\n\\}',
    category: 'snippet',
    diagrams: CLASS,
  },
  {
    label: 'alt / else / end',
    type: 'text',
    detail: '片段',
    info: '插入条件分支：alt 条件 ... else ... end。',
    boost: 30,
    apply: 'alt ${1:条件}\n\t${}\nelse ${2:其他情况}\n\t${}\nend',
    category: 'snippet',
    diagrams: ['sequence', 'activity'],
  },
  {
    label: 'loop / end',
    type: 'text',
    detail: '片段',
    info: '插入循环块：loop 条件 ... end。',
    boost: 30,
    apply: 'loop ${1:条件}\n\t${}\nend',
    category: 'snippet',
    diagrams: ['sequence', 'activity'],
  },
  {
    label: 'note over',
    type: 'text',
    detail: '片段',
    info: '在参与者上方插入注释块。',
    boost: 30,
    apply: 'note over ${1:Alice}\n\t${}\nend note',
    category: 'snippet',
    diagrams: COMMON,
  },
  {
    label: 'activate',
    type: 'text',
    detail: '片段',
    info: '激活参与者的生命线。',
    boost: 30,
    apply: 'activate ${1:Alice}',
    category: 'snippet',
    diagrams: SEQUENCE,
  },
  {
    label: 'deactivate',
    type: 'text',
    detail: '片段',
    info: '结束参与者的生命线激活。',
    boost: 30,
    apply: 'deactivate ${1:Alice}',
    category: 'snippet',
    diagrams: SEQUENCE,
  },
  {
    label: 'participant : as',
    type: 'text',
    detail: '片段',
    info: '参与者显示名称为中文且需要别名时使用，例如 participant "张三" as ZS。',
    boost: 30,
    apply: 'participant "${1:显示名称}" as ${2:Alias}',
    category: 'snippet',
    diagrams: SEQUENCE,
  },
];

/** skinparam 参数名；只在 skinparam 行尾补全，不插入值 */
export const SKINPARAM_ITEMS: readonly CompletionItemSpec[] = (
  [
    ['monochrome', '单色模式；true 输出黑白图'],
    ['shadowing', '是否为元素添加阴影'],
    ['backgroundColor', '图表背景色'],
    ['arrowColor', '箭头颜色'],
    ['arrowFontColor', '箭头标签文字颜色'],
    ['arrowFontSize', '箭头标签字号'],
    ['fontName', '全局字体名称'],
    ['fontColor', '全局字体颜色'],
    ['fontSize', '全局字号'],
    ['defaultFontName', '默认字体名称'],
    ['defaultFontColor', '默认字体颜色'],
    ['defaultFontSize', '默认字号'],
    ['roundCorner', '矩形圆角半径'],
    ['handWritten', '手绘风格开关'],
    ['dpi', '导出分辨率'],
    ['linetype', '连线线型（ortho 等）'],
    ['noteBackgroundColor', '注释背景色'],
    ['noteBorderColor', '注释边框色'],
    ['participantBackgroundColor', '参与者背景色'],
    ['participantBorderColor', '参与者边框色'],
    ['actorBackgroundColor', '角色背景色'],
    ['actorBorderColor', '角色边框色'],
    ['sequenceArrowThickness', '序列图箭头粗细'],
    ['sequenceParticipant', '参与者显示样式'],
    ['classBackgroundColor', '类图元素背景色'],
    ['classBorderColor', '类图元素边框色'],
    ['classFontColor', '类图字体颜色'],
    ['stateBackgroundColor', '状态图元素背景色'],
    ['stateBorderColor', '状态图元素边框色'],
    ['activityBackgroundColor', '活动图元素背景色'],
    ['activityBarColor', '活动图分支条颜色'],
    ['activityBorderColor', '活动图元素边框色'],
    ['componentBackgroundColor', '组件图元素背景色'],
    ['componentBorderColor', '组件图元素边框色'],
    ['componentStyle', '组件显示样式'],
    ['packageBackgroundColor', '包背景色'],
    ['titleFontSize', '标题字号'],
  ] as const
).map(([label, description]) => ({
  label,
  type: 'property',
  detail: 'skinparam 参数',
  info: `skinparam ${label}：${description}`,
  boost: 20,
  category: 'skinparam' as const,
  diagrams: COMMON,
}));

/** 预处理器指令；标签保留前导 !，补全范围从 ! 开始 */
export const DIRECTIVE_ITEMS: readonly CompletionItemSpec[] = PLANTUML_DIRECTIVES.map((label) => ({
  label,
  type: 'keyword',
  detail: '预处理指令',
  info: `PlantUML 预处理器指令：${label}（可引入子图、定义宏或按条件生成内容）`,
  boost: 20,
  category: 'directive' as const,
  diagrams: COMMON,
}));

/** 通用补全池：关键字 + 类型 + 片段；skinparam 与指令由独立上下文触发 */
export const GENERAL_COMPLETION_ITEMS: readonly CompletionItemSpec[] = dedupeByLabel([
  ...KEYWORD_ITEMS,
  ...TYPE_ITEMS,
  ...SNIPPET_ITEMS,
]);

/** 按 label 去重；保留先出现的词条，避免同一候选在列表里出现两次 */
function dedupeByLabel(items: readonly CompletionItemSpec[]): CompletionItemSpec[] {
  const seen = new Set<string>();
  const result: CompletionItemSpec[] = [];
  for (const item of items) {
    if (seen.has(item.label)) continue;
    seen.add(item.label);
    result.push(item);
  }
  return result;
}

/**
 * 计算候选权重：图类型匹配 > 通用词条 > 其他。
 * 片段/别名在词表基础 boost 之上叠加，保证同类图里常用片段仍靠前。
 */
export function completionBoost(item: CompletionItemSpec, diagram: DiagramKind): number {
  if (item.diagrams.includes(diagram)) return item.boost + 40;
  if (item.diagrams.length === 0 || item.diagrams.includes('common')) return item.boost + 20;
  return item.boost;
}
