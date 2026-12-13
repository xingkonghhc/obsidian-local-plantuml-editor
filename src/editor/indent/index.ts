/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 组装 Enter 缩进 feature 描述符，默认始终启用且不提供独立设置开关。
 */

import { isViewComposing } from '../composition';
import type { EditorFeature } from '../registry';
import { createPlantumlIndentExtension } from './continuation';

// 本模块不创建 Compartment、不遍历编辑器；注册与重配由 editor/registry 统一负责。

export { createPlantumlIndentExtension, resolveMemberContinuation } from './continuation';

/** Enter 缩进 feature：无设置开关，始终启用 */
export const indentFeature: EditorFeature = {
  id: 'indent',
  isEnabled: () => true,
  createExtension: () => createPlantumlIndentExtension((view) => isViewComposing(view)),
};
