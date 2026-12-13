/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 集中渲染错误分类、面向用户的中文文案与诊断脱敏，供渲染内核与 UI 共用。
 */

import type { RenderError, RenderErrorKind } from '../types';

/** 一类错误的固定文案；UI 只读取，不得自行拼中文串 */
export interface CopyEntry {
  title: string;
  message: string;
  actions?: RenderError['actions'];
}

/**
 * 完整文案表，按错误分类逐项给出标题与说明。
 * `cancelled` 永不展示，故标题与说明留空。
 */
export const COPY: Record<RenderErrorKind, CopyEntry> = {
  'config-jar-missing': {
    title: '未配置 PlantUML jar',
    message: '请在「设置 → PlantUML Local Editor → PlantUML jar 路径」选择 plantuml.jar 文件。',
    actions: ['open-settings'],
  },
  'java-missing': {
    title: '找不到 Java 运行时',
    message:
      '未检测到可用的 Java。请安装 JRE 11 或更高版本（推荐 17），或在设置中填写 java 可执行文件的完整路径。',
    actions: ['open-settings', 'copy-diagnostics'],
  },
  'java-not-executable': {
    title: 'Java 无法执行',
    message:
      '已找到 Java，但当前用户没有执行权限。macOS/Linux 请检查文件权限（chmod +x），或改填其他 java 路径。',
    actions: ['open-settings', 'copy-diagnostics'],
  },
  syntax: {
    title: 'PlantUML 语法错误',
    message: 'PlantUML 无法解析这段图，请检查 @startuml/@enduml 与语法。',
  },
  timeout: {
    title: '渲染超时',
    message:
      '超过 5 秒仍未出图。图可能过大或 JVM 未就绪；已重启渲染进程。可拆分图片或稍后重试。',
    actions: ['retry'],
  },
  'process-crashed': {
    title: '渲染进程异常退出',
    message: '渲染进程异常退出，已自动重启。若图未更新，请重试或在设置页查看诊断。',
  },
  'process-unavailable': {
    title: '渲染服务不可用',
    message:
      '渲染进程多次异常退出，已停止自动重启。请检查 jar/java 是否可用，保存设置后会自动重试。',
    actions: ['open-settings', 'copy-diagnostics'],
  },
  'protocol-desync': {
    title: '无法解析渲染输出',
    message:
      'plantuml.jar 版本可能不兼容（需要支持 `-pipe -tsvg`）。请升级到较新的 plantuml.jar 后重试。',
    actions: ['retry', 'copy-diagnostics'],
  },
  busy: {
    title: '渲染队列繁忙',
    message: '当前渲染队列已满，本图暂未渲染。修改该代码块或稍后重试即可。',
    actions: ['retry'],
  },
  unexpected: {
    title: '渲染失败',
    message: '发生未预期的错误。请重试；如持续出现，请在设置页复制诊断信息。',
    actions: ['retry', 'copy-diagnostics'],
  },
  'export-raster-failed': {
    title: '复制失败',
    message: '图过大或转换失败，无法生成 PNG。请改用「复制为 SVG」。',
  },
  'export-clipboard-failed': {
    title: '复制失败',
    message: '无法写入系统剪贴板，请检查系统剪贴板权限或重试。',
  },
  cancelled: {
    title: '',
    message: '',
  },
};

/**
 * PlantUML 语法错误标记（SVG 错误图与 stderr 共用）。
 * 措辞随 jar 版本变化，发布前应使用真实 jar 输出校准此表。
 */
export const SYNTAX_MARKERS: readonly string[] = [
  'Syntax Error?',
  'An error has occured',
  'An error has occurred',
  'Error line',
  'Cannot find Graphviz',
  'Dot executable does not exist',
];

/** detail 字段的最大长度（字符） */
export const DETAIL_LIMIT = 500;

/** 从输出文本里识别出的语法错误线索 */
export interface SyntaxHint {
  /** 命中的标记原文 */
  marker: string;
  /** 可定位时的行号 */
  line?: number;
  /** 错误原因短句（已去噪），不含源码全文 */
  detail: string;
}

/** 不属于错误原因的行：欢迎语、license、版本号、宣传 URL 与回显的图边界 */
const NOISE_LINE_PATTERNS: readonly RegExp[] = [
  /welcome to plantuml/i,
  /plantuml version/i,
  /dedication/i,
  /for just \$?\d/i,
  /licen[cs]e/i,
  /https?:\/\//i,
  /^\s*@startuml\b/i,
  /^\s*@enduml\b/i,
];

/**
 * 脱敏：抹掉 home / Users 路径中的用户名，折叠空白并截断。
 * 只用于诊断展示，不改变渲染行为。
 */
export function redact(text: string, limit: number = DETAIL_LIMIT): string {
  if (!text) return '';
  const cleaned = text
    .replace(/([A-Za-z]:)\\Users\\[^\\\s"']+/g, '$1\\Users\\<user>')
    .replace(/(\/(?:home|Users))\/[^/\s"']+/g, '$1/<user>')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, limit)}…`;
}

/** 按统一文案表创建 RenderError；detail 自动脱敏，缺省不写该字段 */
export function createError(kind: RenderErrorKind, detail?: string): RenderError {
  const copy = COPY[kind];
  const error: RenderError = { kind, title: copy.title, message: copy.message };
  if (copy.actions) error.actions = [...copy.actions];
  const safeDetail = detail ? redact(detail) : '';
  if (safeDetail) error.detail = safeDetail;
  return error;
}

/** 判断未知值是否已经是合法 RenderError（防止二次包装丢失 detail） */
function isRenderError(value: unknown): value is RenderError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<RenderError>;
  return (
    typeof candidate.kind === 'string' &&
    Object.prototype.hasOwnProperty.call(COPY, candidate.kind) &&
    typeof candidate.title === 'string' &&
    typeof candidate.message === 'string'
  );
}

/** 把任意异常收敛为 RenderError；render() 永不 reject 的最后一道保险 */
export function normalize(err: unknown): RenderError {
  if (isRenderError(err)) return err;
  if (err instanceof Error) {
    const kind = classifySpawnError(err);
    if (kind !== 'process-unavailable') return createError(kind, err.message);
    return createError('unexpected', err.message);
  }
  if (typeof err === 'string' && err.trim()) return createError('unexpected', err);
  return createError('unexpected');
}

/** 依据 spawn 错误码分类 java 缺失 / 不可执行 */
export function classifySpawnError(err: unknown): RenderErrorKind {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
  if (code === 'ENOENT') return 'java-missing';
  if (code === 'EACCES' || code === 'EPERM') return 'java-not-executable';
  return 'process-unavailable';
}

/** 从一行文本里取出行号（仅在已命中语法标记时调用） */
function extractLine(text: string): number | undefined {
  const match = /\b(?:error\s+)?line\s+(\d+)\b/i.exec(text);
  if (!match) return undefined;
  const line = Number.parseInt(match[1], 10);
  return Number.isFinite(line) && line > 0 ? line : undefined;
}

/** stderr 的权威行号：`Error line N in standard input` */
function extractStderrLine(text: string): number | undefined {
  const match = /\berror\s+line\s+(\d+)\s+in\s+standard\s+input\b/i.exec(text);
  if (!match) return undefined;
  const line = Number.parseInt(match[1], 10);
  return Number.isFinite(line) && line > 0 ? line : undefined;
}

/** SVG 错误图里的行号只认 `[From string (line N)]`，绝不扫描用户源码标签 */
function extractFromStringLine(text: string): number | undefined {
  const match = /\[\s*from\s+string\s*\(\s*line\s+(\d+)\s*\)?\s*\]/i.exec(text);
  if (!match) return undefined;
  const line = Number.parseInt(match[1], 10);
  return Number.isFinite(line) && line > 0 ? line : undefined;
}

/** 返回首个命中的语法标记原文；未命中为 null */
function findMarker(text: string): string | null {
  if (!text) return null;
  const haystack = text.toLowerCase();
  for (const marker of SYNTAX_MARKERS) {
    if (haystack.includes(marker.toLowerCase())) return marker;
  }
  return null;
}

/** 一行是否属于欢迎语/license/版本/回显边界等噪音 */
function isNoiseLine(line: string): boolean {
  const text = line.trim();
  if (!text) return true;
  if (/^error$/i.test(text)) return true;
  if (/^-?\d+$/.test(text)) return true;
  if (/^error\s+line\s+\d+\s+in\s+standard\s+input/i.test(text)) return true;
  if (/^\[\s*from\s+string/i.test(text)) return true;
  return NOISE_LINE_PATTERNS.some((pattern) => pattern.test(text));
}

/** 从 stderr 中提取错误原因短句：优先含语法标记的行 */
function extractReason(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !isNoiseLine(line));
  const marked = lines.find((line) => !/^error\s+line\b/i.test(line) && findMarker(line) !== null);
  return redact(marked ?? '', 200);
}

/** 取命中标记所在行的可读片段（剥掉 SVG 标签） */
function extractSnippet(text: string, index: number, marker: string): string {
  const before = text.lastIndexOf('\n', index);
  const after = text.indexOf('\n', index + marker.length);
  const raw = text.slice(before < 0 ? 0 : before + 1, after < 0 ? text.length : after);
  const stripped = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return stripped || marker;
}

/** 在任意文本中查找语法错误标记；保留宽松语义供旧调用方使用 */
export function detectSyntax(text: string): SyntaxHint | null {
  const marker = findMarker(text);
  if (!marker) return null;
  const index = text.toLowerCase().indexOf(marker.toLowerCase());
  return {
    marker,
    line: extractLine(text),
    detail: extractSnippet(text, index, marker),
  };
}

/**
 * 只从 stderr 检测语法错误：行号优先 `Error line N in standard input`。
 * stderr 是 PlantUML 的权威定位来源，不受 SVG 内嵌源码干扰。
 */
export function detectSyntaxFromStderr(text: string): SyntaxHint | null {
  if (!text) return null;
  const marker = findMarker(text);
  const line = extractStderrLine(text);
  if (!marker && line === undefined) return null;
  return { marker: marker ?? 'Error line', line, detail: extractReason(text) };
}

/**
 * 从 SVG 错误图中检测语法错误：只用于 stderr 缺失时的兜底。
 * 行号只解析 `[From string (line N)]`，不扫描图内嵌的用户源码。
 */
export function detectSyntaxInSvg(svg: string): SyntaxHint | null {
  const marker = findMarker(svg);
  if (!marker) return null;
  return { marker, line: extractFromStringLine(svg), detail: '' };
}

/** 一次语法错误解析的原始输入 */
export interface SyntaxContext {
  /** 当前帧的 SVG 输出（错误图） */
  svg: string;
  /** 当前帧的 stderr 尾部（累计 pipe 流定位） */
  stderr: string;
  /** 当前帧首行之前已写入 stdin 的行数（0 基偏移） */
  lineOffset: number;
  /** 实际写入 stdin 的归一化源码，用于范围校验与出错行反查 */
  source: string;
}

/** 行号是否落在源码 1..总行数 范围内 */
function inSourceRange(line: number | undefined, total: number): line is number {
  return typeof line === 'number' && line >= 1 && line <= total;
}

/** 归一化源码行数组，供范围校验与反查共用 */
function sourceLines(source: string): string[] {
  return source ? source.replace(/\r\n?/g, '\n').split('\n') : [];
}

/** 把错误输出还原成可能回显的源码行：剥掉 SVG 标签后逐行收集 */
function echoedLines(svg: string, stderr: string): string[] {
  const fromSvg = svg.replace(/<[^>]*>/g, '\n').split('\n');
  const fromStderr = stderr.split(/\r?\n/);
  return [...fromSvg, ...fromStderr]
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isNoiseLine(line));
}

/**
 * 用错误输出里回显的源码行反查行号。
 * 从后往前找：错误图按源码顺序回显，出错行通常最后出现，避免命中 @startuml。
 */
function matchEchoedLine(lines: string[], source: string): number | null {
  const candidates = sourceLines(source);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const found = candidates.findIndex((line) => line.trim() === lines[index]);
    if (found >= 0) return found + 1;
  }
  return null;
}

/**
 * 解析语法错误：行号以当前图的 SVG 相对行号优先（`[From string (line N)]`），
 * stderr 累计行号减 lineOffset 次之，都越界时用错误输出回显的源码行反查；
 * 原因文本仍只取 stderr 的去噪结果，避免把欢迎语/版本带回 UI。
 */
export function resolveSyntaxHint(context: SyntaxContext): SyntaxHint | null {
  const svgHint = detectSyntaxInSvg(context.svg);
  const stderrHint = detectSyntaxFromStderr(context.stderr);
  const hint = stderrHint ?? svgHint;
  if (!hint) return null;

  const total = sourceLines(context.source).length;
  let line: number | undefined;
  const svgLine = svgHint?.line;
  if (inSourceRange(svgLine, total)) line = svgLine;
  if (line === undefined && typeof stderrHint?.line === 'number') {
    const shifted = stderrHint.line - context.lineOffset;
    if (inSourceRange(shifted, total)) line = shifted;
  }
  if (line === undefined) {
    const matched = matchEchoedLine(echoedLines(context.svg, context.stderr), context.source);
    if (matched !== null) line = matched;
  }

  return {
    marker: hint.marker,
    ...(line !== undefined ? { line } : {}),
    detail: stderrHint?.detail || svgHint?.detail || '',
  };
}

/** 按行号从归一化源码中取出错行（1 基）；越界或空返回 null */
export function sourceLineAt(source: string, line: number): string | null {
  if (!Number.isFinite(line) || line < 1) return null;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const text = lines[line - 1] ?? '';
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

/**
 * 由语法线索构造 RenderError：有行号时消息为「第 N 行：原因」，
 * 无行号时明确提示「未能定位行号」；detail 只保留出错行源码片段。
 */
export function createSyntaxError(hint?: SyntaxHint | null, snippet?: string | null): RenderError {
  const error = createError('syntax');
  if (!hint) return error;
  const reason = redact(hint.detail, 200) || COPY.syntax.message;
  if (hint.line) {
    error.line = hint.line;
    error.message = `第 ${hint.line} 行：${reason}`;
  } else {
    error.message = `未能定位行号：${reason}`;
  }
  const code = snippet?.trim();
  if (code) error.detail = redact(code, 200);
  return error;
}
