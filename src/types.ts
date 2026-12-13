/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 定义跨模块共享的类型契约（设置、渲染、进程、UI、导出与注册签名）。
 */

import type { Plugin } from 'obsidian';
import type { EditorSettings } from './editor/shared/types';
import { DEFAULT_EDITOR_SETTINGS } from './editor/shared/types';
import type { DiagnosticsSettings } from './diagnostics/settings';
import { DEFAULT_DIAGNOSTICS_SETTINGS } from './diagnostics/settings';
import { DEFAULT_INLINE_APPEARANCE, type InlineImageAlign } from './appearance/inline-align';

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------

/** 预览模式：浮窗（光标在块内时边写边看）或原生（光标离开后内联出图） */
export type PreviewMode = 'floating' | 'native';

/** 外观设置；当前仅包含内联图对齐，浮窗与查看器不受影响 */
export interface AppearanceSettings {
  /** 内联图水平对齐，默认 'left' */
  inlineAlign: InlineImageAlign;
}

/** 插件设置模型（持久化到 Obsidian 的 data.json） */
export interface PlantumlSettings {
  /** plantuml.jar 绝对路径；空字符串 = 未配置 */
  jarPath: string;
  /** java 可执行文件路径；空字符串 = 使用 PATH 中的 java */
  javaPath: string;
  /** 预览模式，默认 'floating' */
  previewMode: PreviewMode;
  /** 外观设置（内联图对齐）；旧数据缺失时补默认值 */
  appearance: AppearanceSettings;
  /** 编辑器功能设置（语法高亮 / 代码补全）；唯一持久化真相 */
  editor: EditorSettings;
  /** 诊断日志设置；默认启用且只记录基础事件 */
  diagnostics: DiagnosticsSettings;
}

/** 默认设置；读取持久化数据后必须与它合并 */
export const DEFAULT_SETTINGS: PlantumlSettings = {
  jarPath: '',
  javaPath: '',
  previewMode: 'floating',
  appearance: { ...DEFAULT_INLINE_APPEARANCE },
  editor: {
    highlight: { ...DEFAULT_EDITOR_SETTINGS.highlight },
    completion: { ...DEFAULT_EDITOR_SETTINGS.completion },
  },
  diagnostics: { ...DEFAULT_DIAGNOSTICS_SETTINGS },
};

/** 设置读写与变更广播契约 */
export interface SettingsApi {
  get(): PlantumlSettings;
  /** 合并写入并持久化；会触发 onDidChange */
  save(patch: Partial<PlantumlSettings>): Promise<void>;
  /** 返回取消订阅函数；模式/路径变更都必须广播 */
  onDidChange(cb: (next: PlantumlSettings, prev: PlantumlSettings) => void): () => void;
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

/** MVP 只产出 SVG */
export type DiagramFormat = 'svg';

/** 一次渲染请求；ownerKey 标识代码块，seq 用于丢弃过期结果 */
export interface RenderRequest {
  /** 原始代码块内容（已去除围栏），由渲染层负责归一化 */
  source: string;
  format: DiagramFormat;
  /** 逻辑归属：sourcePath + ':' + blockStartLine；用于队列合并与状态关联，不参与缓存 */
  ownerKey: string;
  /** 单调递增序号；UI 用它丢弃过期结果 */
  seq: number;
}

/** 渲染阶段，供 onStage 回调推进 UI 状态 */
export type RenderStage = 'queued' | 'started' | 'cache-hit' | 'done';

/** 渲染可选项 */
export interface RenderOptions {
  /** 只影响「结果是否送达」，不中断 JVM 管道 */
  signal?: AbortSignal;
  onStage?: (stage: RenderStage) => void;
}

/** 渲染成功 */
export interface RenderSuccess {
  status: 'ok';
  svg: string;
  seq: number;
  cacheHit: boolean;
  elapsedMs: number;
}

/** 渲染被取消（被取代 / 主动中止 / 插件卸载） */
export interface RenderCancelled {
  status: 'cancelled';
  seq: number;
  reason: 'superseded' | 'aborted' | 'disposed';
}

/** 渲染失败 */
export interface RenderFailure {
  status: 'error';
  error: RenderError;
  seq: number;
}

/** 渲染结果联合类型；render() 永不 reject */
export type RenderResult = RenderSuccess | RenderCancelled | RenderFailure;

/** 渲染门面契约 */
export interface Renderer {
  render(req: RenderRequest, opts?: RenderOptions): Promise<RenderResult>;
  /**
   * 同步取图：先归一再查内存索引，最后查磁盘缓存；未命中返回 null。
   * 供挂载/导出路径同帧出图，绝不触发渲染请求。
   */
  peek(input: { source: string; format: DiagramFormat }): string | null;
  /** 加载后预热：验证分帧协议并摊薄 JVM 冷启动；失败只记诊断，不抛 */
  warmup(): Promise<void>;
  /** 设置变更（jar/java 路径）后调用：清缓存、杀进程、重置重启预算 */
  reset(): Promise<void>;
  /** 只清缓存，不重启进程（预览模式切换不需要） */
  clearCache(): void;
  /** 环境自检：返回可展示诊断，不抛异常 */
  diagnose(): Promise<EnvReport>;
  dispose(): Promise<void>;
}

// ---------------------------------------------------------------------------
// 进程抽象（可注入，便于无 Java 环境单测）
// ---------------------------------------------------------------------------

/**
 * 子进程启动器抽象；生产实现基于 child_process.spawn，测试使用 FakeProcessRunner。
 * 只定义最小契约，具体句柄类型由渲染实现补充。
 */
export interface ProcessRunner {
  spawn(options: {
    command: string;
    args: readonly string[];
    cwd?: string;
    env?: Record<string, string | undefined>;
  }): {
    readonly pid?: number;
    /** 写入 stdin；失败通过 onError 通知，不抛 */
    write(chunk: string): void;
    /** 关闭 stdin（JVM 在 EOF 时自行退出，这是首选终止路径） */
    end(): void;
    kill(): void;
    onStdout(cb: (chunk: Buffer) => void): void;
    onStderr(cb: (chunk: Buffer) => void): void;
    onError(cb: (err: Error) => void): void;
    onExit(cb: (info: { code: number | null; signal: string | null; error?: Error }) => void): void;
  };
}

// ---------------------------------------------------------------------------
// 错误与环境报告
// ---------------------------------------------------------------------------

/** 渲染错误分类 */
export type RenderErrorKind =
  | 'config-jar-missing'
  | 'java-missing'
  | 'java-not-executable'
  | 'syntax'
  | 'timeout'
  | 'process-crashed'
  | 'process-unavailable'
  | 'protocol-desync'
  | 'busy'
  | 'unexpected'
  | 'export-raster-failed'
  | 'export-clipboard-failed'
  | 'cancelled';

/** 面向用户的错误结构；标题与说明必须来自统一文案表 */
export interface RenderError {
  kind: RenderErrorKind;
  /** 面向用户的一句话标题 */
  title: string;
  /** 面向用户的可操作说明（已本地化） */
  message: string;
  /** 追加动作按钮；由 UI 决定渲染方式 */
  actions?: Array<'open-settings' | 'retry' | 'copy-diagnostics'>;
  /** 仅诊断用：截断后的 stderr/异常信息，不含源码 */
  detail?: string;
  /** 结构化语法错误行号（1 基，相对代码块首行内容）；无法定位时缺省 */
  line?: number;
}

/** 环境自检报告，供设置页诊断区展示 */
export interface EnvReport {
  jar: { configured: boolean; path: string; exists: boolean; size: number; mtimeMs: number };
  java: { command: string; found: boolean; version?: string; error?: string };
  ok: boolean;
  /** 最近一次失败的可读诊断 */
  lastError?: RenderError;
}

// ---------------------------------------------------------------------------
// UI 与导出
// ---------------------------------------------------------------------------

/** 查看器打开所需的输入 */
export interface ViewerInput {
  svg: string;
  /** 例：'diagram.puml · 块 2' */
  title: string;
  ownerKey: string;
}

/** 查看器契约（单实例，已打开则替换内容） */
export interface ViewerApi {
  open(input: ViewerInput): void;
  close(): void;
  destroy(): void;
}

/** 浮窗契约；内容由 processor 单向下推，浮窗不自己渲染 */
export interface FloatingApi {
  /** 光标进入/停在某个 plantuml 块；由 processor 推送内容与状态 */
  bindTo(block: FloatingBlockRef): void;
  /**
   * 光标离开某个块（移到其他块或非代码块）。
   * 清除该块的关闭抑制并隐藏浮窗；重新进入时再显示。可选，旧实现可忽略。
   */
  onBlockLeave?(blockId: string): void;
  /**
   * 光标重新进入某个块。即使快照未变化也必须重新显示，
   * 供 processor 绕过 activeBlock 去重。可选，缺省时退回 bindTo。
   */
  onBlockEnter?(block: FloatingBlockRef): void;
  /** 模式切到 native / 插件卸载 */
  hide(): void;
  destroy(): void;
}

/** 浮窗绑定的代码块快照 */
export interface FloatingBlockRef {
  ownerKey: string;
  sourcePath: string;
  /** 已有图（null → 显示「渲染中/空」态） */
  svg: string | null;
  /** 渲染源码；错误时供内联/浮窗展示源码面板，缺省不显示源码 */
  source?: string;
  title: string;
  /** 由 processor 推送，浮窗只做展示，不发起渲染 */
  state: 'empty' | 'rendering' | 'ready' | 'stale' | 'error';
  error?: RenderError;
}

/** 剪贴板导出契约 */
export interface ExportApi {
  copyPng(svg: string): Promise<ExportResult>;
  copySvg(svg: string): Promise<ExportResult>;
}

/** 导出结果；失败时携带统一错误结构 */
export interface ExportResult {
  ok: boolean;
  error?: RenderError;
}

// ---------------------------------------------------------------------------
// 模块注册签名
// ---------------------------------------------------------------------------

/**
 * 各 UI/功能模块统一的注册签名。
 * 只接收 plugin；需要依赖注入时扩展为 (plugin, deps)。
 */
export type ModuleRegister = (plugin: Plugin) => void;
