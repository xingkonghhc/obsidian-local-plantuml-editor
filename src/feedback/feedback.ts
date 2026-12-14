/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-14
 * @responsibility 提供问题反馈入口、诊断摘要生成与复制能力，摘要不包含 jar/Java 路径与笔记正文。
 */

import { DEFAULT_SETTINGS } from '../types';
import type { PlantumlSettings } from '../types';

// 本模块不依赖 Obsidian 运行时：提示函数由宿主注入，便于在无 Obsidian 环境直接单测。

/** 新建 Issue 页面；只打开空白模板，不预填任何本地信息 */
export const ISSUES_URL = 'https://github.com/xingkonghhc/obsidian-local-plantuml-editor/issues/new';

/** 项目仓库主页，供设置页展示 */
export const REPO_URL = 'https://github.com/xingkonghhc/obsidian-local-plantuml-editor';

/** 提示函数；生产环境由宿主注入 Notice，测试可省略 */
export type Notify = (message: string) => void;

/** 反馈入口的可选依赖 */
export interface FeedbackUiOptions {
  /** 打开失败时用于提示用户 */
  notify?: Notify;
  /** 覆盖默认 Issue 地址；仅供测试或后续扩展 */
  url?: string;
}

/** 诊断摘要输入；版本、平台等由宿主读取后传入，纯函数不自行探测 */
export interface DiagnosticSummaryInput {
  /** 插件版本，例如 manifest.json 中的 0.1.0 */
  manifestVersion?: string;
  /** Obsidian 版本；无法读取时省略 */
  obsidianVersion?: string;
  /** 平台描述，例如 macOS / Windows / Linux */
  platform?: string;
  /** 当前设置；缺省时使用默认值 */
  settings?: PlantumlSettings;
  /** 诊断日志绝对路径；空字符串表示日志不可用 */
  logPath?: string;
}

/** Electron shell 的最小契约；只声明打开外链所需的方法 */
interface ElectronShellLike {
  /** unknown 会吸收 Promise<unknown>；调用点只 await，不消费返回值 */
  openExternal?(url: string): unknown;
}

/** 读取 Electron 的 shell；不可用时返回 null */
function getElectronShell(): ElectronShellLike | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & { require?: (id: string) => unknown };
  if (typeof win.require !== 'function') return null;
  try {
    const electron = win.require('electron') as { shell?: ElectronShellLike } | null;
    return electron?.shell ?? null;
  } catch {
    // 非 Electron 环境（如浏览器或测试）没有该模块，回落到 window.open
    return null;
  }
}

/** 安全调用提示函数；提示自身异常不得影响主流程 */
function notifyUser(notify: Notify | undefined, message: string): void {
  if (!notify) return;
  try {
    notify(message);
  } catch {
    // 提示失败时静默，避免把反馈入口的错误扩散给调用方
  }
}

/** 把任意值转成单行文本；空值使用回退文案 */
function toLine(value: unknown, fallback = '未知'): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text.replace(/\s+/g, ' ') : fallback;
}

/** 预览模式的中文标签 */
function previewModeLabel(settings: PlantumlSettings): string {
  return settings.previewMode === 'native' ? '原生模式' : '浮窗模式';
}

/** 内联图对齐的中文标签；未知值回落到靠左 */
function alignLabel(settings: PlantumlSettings): string {
  const labels: Record<string, string> = { left: '靠左', center: '居中', right: '靠右' };
  return labels[settings.appearance.inlineAlign] ?? '靠左';
}

/** 补全开关描述：关闭时不再展示触发方式 */
function completionLabel(settings: PlantumlSettings): string {
  const completion = settings.editor.completion;
  if (!completion.enabled) return '关闭';
  return `开启（${completion.autoPopup ? '自动弹出 + Ctrl+Space' : '仅 Ctrl+Space'}）`;
}

/** 诊断日志开关描述；开启时补充详细字段状态 */
function diagnosticsLabel(settings: PlantumlSettings): string {
  const diagnostics = settings.diagnostics;
  if (!diagnostics.enabled) return '关闭';
  return `开启（详细字段${diagnostics.verbose ? '开启' : '关闭'}）`;
}

/**
 * 生成可公开粘贴的 Markdown 诊断摘要。
 * 只包含版本、平台与功能开关，绝不拼接 jarPath / javaPath 或笔记正文。
 */
export function buildDiagnosticSummary(input: DiagnosticSummaryInput = {}): string {
  const settings = input.settings ?? DEFAULT_SETTINGS;
  const logPath = toLine(input.logPath, '不可用（诊断日志未启用）');
  return [
    '### 诊断信息',
    '',
    `- 插件版本：${toLine(input.manifestVersion)}`,
    `- Obsidian 版本：${toLine(input.obsidianVersion)}`,
    `- 平台：${toLine(input.platform)}`,
    '',
    `- 预览模式：${previewModeLabel(settings)}`,
    `- 内联图对齐：${alignLabel(settings)}`,
    `- 语法高亮：${settings.editor.highlight.enabled ? '开启' : '关闭'}`,
    `- 代码补全：${completionLabel(settings)}`,
    `- 诊断日志：${diagnosticsLabel(settings)}`,
    `- 日志路径：${logPath}`,
    '',
    '> 本摘要由插件自动生成，不包含 jar/Java 路径与笔记正文。',
  ].join('\n');
}

/**
 * 打开 GitHub 新建 Issue 页面。
 * 依次尝试 Electron shell.openExternal、window.open，均失败时通过注入的提示函数告知手动访问。
 */
export async function openIssuePage(options: FeedbackUiOptions = {}): Promise<boolean> {
  const url = toLine(options.url, ISSUES_URL);
  const shell = getElectronShell();
  if (shell?.openExternal) {
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      // 继续尝试浏览器兜底
    }
  }

  try {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      const opened = window.open(url, '_blank', 'noopener,noreferrer');
      if (opened) return true;
    }
  } catch {
    // 弹窗被拦截或环境不支持，落到提示兜底
  }

  notifyUser(options.notify, `无法自动打开浏览器，请手动访问：${url}`);
  return false;
}

/** 读取系统剪贴板；非安全上下文或不可用时返回 null */
function getClipboard(): Clipboard | null {
  if (typeof navigator === 'undefined') return null;
  try {
    return navigator.clipboard ?? null;
  } catch {
    // 访问 clipboard 可能直接抛异常，视为不可用
    return null;
  }
}

/** 把诊断摘要写入剪贴板；失败时提示用户手动复制 */
export async function copyDiagnosticSummary(
  summary: string,
  options: FeedbackUiOptions = {},
): Promise<boolean> {
  const text = typeof summary === 'string' ? summary : '';
  if (!text.trim()) {
    notifyUser(options.notify, '没有可复制的诊断信息。');
    return false;
  }

  const clipboard = getClipboard();
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒时继续走提示兜底
    }
  }

  notifyUser(options.notify, '复制失败：剪贴板不可用，请手动复制诊断信息。');
  return false;
}
