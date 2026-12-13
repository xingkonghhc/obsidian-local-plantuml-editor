/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 定义诊断日志设置结构、默认值与旧数据迁移纯函数。
 */

// 本模块不依赖 Obsidian/DOM，设置页与插件入口共用同一套迁移规则。

/** 诊断日志设置 */
export interface DiagnosticsSettings {
  /** 总开关；默认开启 */
  enabled: boolean;
  /** 详细日志；默认关闭 */
  verbose: boolean;
}

/** 默认诊断设置；每次使用独立副本，避免调用方修改共享常量 */
export const DEFAULT_DIAGNOSTICS_SETTINGS: DiagnosticsSettings = {
  enabled: true,
  verbose: false,
};

/** 迁移任意持久化数据：缺失/非法时回落到默认值，只有显式 false/true 才改变开关 */
export function normalizeDiagnosticsSettings(raw: unknown): DiagnosticsSettings {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  return {
    enabled: source.enabled !== false,
    verbose: source.verbose === true,
  };
}
