/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 以纯函数真值表判定各渲染触发源是否允许调度，把「是否渲染」的决定从运行时与视图层集中到一处。
 */

import { hasSvgForSource, type BlockSnapshot } from './state';

/** 渲染触发源：挂载、块内编辑、离开块、保存、手动/设置刷新 */
export type RenderTrigger = 'mount' | 'edit' | 'leave' | 'save' | 'manual';

/** 判定一次调度所需的全部事实；不依赖 Obsidian、DOM 或编辑器类型 */
export interface TriggerFacts {
  trigger: RenderTrigger;
  /** 快照；尚未登记时为 null */
  snapshot: BlockSnapshot | null;
  /** 当前文档中的块源码（已去围栏） */
  source: string;
  /** 光标是否位于本块内 */
  cursorInside: boolean;
}

/**
 * 触发门禁真值表：
 * - mount：没有对应当前源码的 SVG 才允许首渲/补渲；
 * - edit：仅光标在块内且当前源码尚无 SVG；
 * - leave：有快照且当前源码尚无 SVG；
 * - save：仅光标在块内且当前源码尚无 SVG；
 * - manual：恒允许（显式重试/设置变更）。
 */
export function shouldSchedule(facts: TriggerFacts): boolean {
  const current = hasSvgForSource(facts.snapshot, facts.source);
  switch (facts.trigger) {
    case 'manual':
      return true;
    case 'mount':
      return !current;
    case 'edit':
      return facts.cursorInside && !current;
    case 'leave':
      return facts.snapshot !== null && !current;
    case 'save':
      return facts.cursorInside && !current;
    default:
      return false;
  }
}
