/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-14
 * @responsibility 把反馈能力接入 Obsidian 运行时：注入 Notice 提示、平台与版本信息，并生成可复制的诊断摘要。
 */

import { Notice, Platform } from 'obsidian';
import type { PlantumlSettings } from '../types';
import { getLogFilePath } from '../diagnostics/logger';
import {
  buildDiagnosticSummary,
  copyDiagnosticSummary,
  openIssuePage,
} from './feedback';

/** 反馈动作所需的宿主上下文；设置用 getter 读取，避免使用设置页打开时的旧快照 */
export interface FeedbackContext {
  /** 读取当前插件设置 */
  getSettings: () => PlantumlSettings;
  /** 插件版本（manifest.json 的 version） */
  manifestVersion: string;
  /** 诊断日志路径；缺省读取诊断日志单例 */
  getLogPath?: () => string;
}

/** 命令面板与设置页共用的反馈动作 */
export interface FeedbackActions {
  /** 打开新建 Issue 页面 */
  openIssue(): Promise<void>;
  /** 复制诊断摘要到剪贴板 */
  copyDiagnostics(): Promise<void>;
}

/** 统一提示入口；Notice 只在宿主层创建，反馈模块保持无 Obsidian 依赖 */
function notify(message: string): void {
  new Notice(message);
}

/** 把 Platform 转成可读的系统描述 */
function describePlatform(platform = Platform): string {
  if (platform.isMacOS) return 'macOS';
  if (platform.isWin) return 'Windows';
  if (platform.isLinux) return 'Linux';
  if (platform.isIosApp) return 'iOS';
  if (platform.isAndroidApp) return 'Android';
  return '未知';
}

/** 读取 Obsidian 版本；宿主未暴露时回落到「未知」，不影响摘要生成 */
function describeObsidianVersion(): string {
  try {
    if (typeof window === 'undefined') return '未知';
    const host = (window as Window & { app?: { appVersion?: unknown } }).app;
    return typeof host?.appVersion === 'string' ? host.appVersion : '未知';
  } catch {
    return '未知';
  }
}

/** 创建反馈动作；命令面板与设置页共用同一套摘要与提示逻辑 */
export function createFeedbackActions(context: FeedbackContext): FeedbackActions {
  const summarize = (): string => buildDiagnosticSummary({
    manifestVersion: context.manifestVersion,
    obsidianVersion: describeObsidianVersion(),
    platform: describePlatform(),
    settings: context.getSettings(),
    logPath: (context.getLogPath ?? getLogFilePath)(),
  });

  return {
    async openIssue(): Promise<void> {
      await openIssuePage({ notify });
    },
    async copyDiagnostics(): Promise<void> {
      const copied = await copyDiagnosticSummary(summarize(), { notify });
      if (copied) notify('诊断信息已复制到剪贴板，请粘贴到问题描述中。');
    },
  };
}
