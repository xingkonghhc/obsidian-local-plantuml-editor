/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 把渲染得到的 SVG 以 PNG 位图或 SVG 文本写入系统剪贴板，并返回结构化结果供菜单提示。
 */

import type { ExportApi, ExportResult, ModuleRegister, RenderError } from '../types';

// ---------------------------------------------------------------------------
// 常量与错误文案
// ---------------------------------------------------------------------------

/** 光栅化画布的单边上限；超出时按比例缩小，避免 canvas 分配失败 */
export const MAX_RASTER_DIM = 8192;

/** 单个 SVG 解码/PNG 编码的超时；避免异常输入让菜单永远停在等待态 */
const RASTER_TIMEOUT_MS = 10_000;

/** 缩放系数的合法区间；与查看器的缩放上限保持一致的量级 */
const SCALE_MIN = 0.1;
const SCALE_MAX = 8;

/** SVG 根标签；用于补 xmlns 与读取尺寸 */
const SVG_ROOT = /<svg\b[^>]*>/i;

/**
 * 导出错误的两条固定文案。
 * 导出层不 import 渲染层，因此不能复用 render/errors 的文案表；
 * 这里保持与错误卡片相同的措辞，改动时两处需同步。
 */
const EXPORT_COPY: Record<'export-raster-failed' | 'export-clipboard-failed', { title: string; message: string }> = {
  'export-raster-failed': {
    title: '复制失败',
    message: '图过大或转换失败，无法生成 PNG。请改用「复制为 SVG」。',
  },
  'export-clipboard-failed': {
    title: '复制失败',
    message: '无法写入系统剪贴板，请检查系统剪贴板权限或重试。',
  },
};

// ---------------------------------------------------------------------------
// 对外 API
// ---------------------------------------------------------------------------

/** 复制 SVG 文本到剪贴板；平台支持时同时写 image/svg+xml、HTML 与纯文本 */
export async function copySvgToClipboard(svgText: string): Promise<ExportResult> {
  const svg = typeof svgText === 'string' ? svgText : '';
  if (!svg.trim()) return fail('export-clipboard-failed', '没有可复制的 SVG 内容');
  return (await writeSvg(svg)) ? ok() : fail('export-clipboard-failed');
}

/**
 * 把 SVG 光栅化为 PNG 后复制到剪贴板。
 * @param scale 光栅化倍率，默认 2（相当于 2x 截图清晰度）
 */
export async function copyPngToClipboard(svgText: string, scale = 2): Promise<ExportResult> {
  const svg = typeof svgText === 'string' ? svgText : '';
  if (!svg.trim()) return fail('export-raster-failed', '没有可复制的 SVG 内容');

  const raster = await rasterizeSvg(svg, scale);
  if (!('blob' in raster)) return fail('export-raster-failed', raster.detail);
  return (await writePng(raster.blob)) ? ok() : fail('export-clipboard-failed');
}

/** 供 view/ui 注入使用的稳定门面；函数本身无状态，可安全共享 */
export const exportApi: ExportApi = {
  copyPng: (svg: string) => copyPngToClipboard(svg),
  copySvg: (svg: string) => copySvgToClipboard(svg),
};

/**
 * 注册导出能力。
 * 右键菜单按渲染表面在挂载时调用 `export/menu.ts` 的 attachDiagramMenu 绑定；
 * 剪贴板写入没有常驻资源，此入口只保留 main.ts 的装配契约。
 */
export const registerExport: ModuleRegister = () => {
  // 无常驻监听器或定时器需要清理。
};

// ---------------------------------------------------------------------------
// 结果构造
// ---------------------------------------------------------------------------

function ok(): ExportResult {
  return { ok: true };
}

function fail(kind: 'export-raster-failed' | 'export-clipboard-failed', detail?: string): ExportResult {
  const copy = EXPORT_COPY[kind];
  const error: RenderError = { kind, title: copy.title, message: copy.message };
  if (detail) error.detail = detail.slice(0, 500);
  return { ok: false, error };
}

// ---------------------------------------------------------------------------
// 光栅化
// ---------------------------------------------------------------------------

interface Size {
  width: number;
  height: number;
}

type RasterOutcome = { blob: Blob } | { detail: string };

/**
 * 把 SVG 光栅化为 PNG Blob。
 * 任何异常都收敛为 `{ detail }`，调用方据此返回 export-raster-failed。
 */
async function rasterizeSvg(svg: string, scale: number): Promise<RasterOutcome> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { detail: '当前环境不支持 canvas 光栅化，请改用「复制为 SVG」' };
  }

  let objectUrl: string | null = null;
  try {
    const source = ensureSvgNamespace(svg);
    const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    objectUrl = createSvgUrl(source, blob);

    const image = await loadImage(objectUrl);
    const size = resolveRasterSize(svg, image, scale);
    if (!size) return { detail: rasterHint(svg, '无法读取 SVG 尺寸') };

    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;

    const context = canvas.getContext('2d');
    if (!context) return { detail: rasterHint(svg, '当前环境不支持 canvas 2d') };

    // 外部引用导致的画布污染会在 drawImage/toBlob 阶段抛 SecurityError，统一按光栅化失败处理
    context.drawImage(image, 0, 0, size.width, size.height);
    return { blob: await canvasToBlob(canvas) };
  } catch (error) {
    return { detail: rasterHint(svg, errorMessage(error)) };
  } finally {
    if (objectUrl) revokeObjectUrl(objectUrl);
  }
}

/** 解析 SVG 根标签并补齐 xmlns；PlantUML 输出通常已带，缺失时浏览器会拒绝解码 */
function ensureSvgNamespace(svg: string): string {
  const tag = SVG_ROOT.exec(svg)?.[0];
  if (!tag) return svg;
  if (/(?:^|\s)xmlns\s*=/i.test(tag)) return svg;
  const withNamespace = tag.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return svg.replace(tag, withNamespace);
}

/** 读取 SVG 声明尺寸；优先 width/height，缺失时退回 viewBox */
function parseSvgSize(svg: string): Size | null {
  const tag = SVG_ROOT.exec(svg)?.[0];
  if (!tag) return null;

  const width = parseLength(readAttribute(tag, 'width'));
  const height = parseLength(readAttribute(tag, 'height'));
  if (width && height) return { width, height };

  const viewBox = readAttribute(tag, 'viewBox');
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map((part) => Number.parseFloat(part));
    if (parts.length === 4 && isPositive({ width: parts[2], height: parts[3] })) {
      return { width: parts[2], height: parts[3] };
    }
  }

  return null;
}

/** 只接受纯数字或 px 长度；其它单位交给 viewBox 兜底 */
function parseLength(raw: string | null): number | null {
  if (!raw) return null;
  const match = /^\s*([\d.]+)\s*(?:px)?\s*$/i.exec(raw);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function readAttribute(tag: string, name: string): string | null {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = pattern.exec(tag);
  if (!match) return null;
  return match[1] ?? match[2] ?? null;
}

/** 计算最终画布像素：先乘 scale，再按 MAX_RASTER_DIM 等比缩小 */
function resolveRasterSize(svg: string, image: HTMLImageElement, scale: number): Size | null {
  const natural: Size = { width: image.naturalWidth, height: image.naturalHeight };
  const base = parseSvgSize(svg) ?? (isPositive(natural) ? natural : null);
  if (!base) return null;

  const safeScale = clampScale(scale);
  let width = Math.max(1, Math.round(base.width * safeScale));
  let height = Math.max(1, Math.round(base.height * safeScale));

  const longest = Math.max(width, height);
  if (longest > MAX_RASTER_DIM) {
    const ratio = MAX_RASTER_DIM / longest;
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
  }
  return { width, height };
}

function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, scale));
}

function isPositive(size: Size): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

/** SVG 用 Blob URL 为主路径；缺少 createObjectURL 的环境退化为 data URI（需要原文） */
function createSvgUrl(svg: string, blob: Blob): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      return URL.createObjectURL(blob);
    } catch {
      // 继续走 data URI 兜底
    }
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** PNG 兜底只能依赖 Blob URL；环境不支持时返回 null */
function createBlobUrl(blob: Blob): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  try {
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

function revokeObjectUrl(url: string): void {
  if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

/** 等待 <img> 解码 SVG；超时或 onerror 都 reject，避免菜单悬挂 */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    let settled = false;
    let timer: number | null = null;

    const settle = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (error) reject(error);
      else resolve(image);
    };

    timer = window.setTimeout(() => settle(new Error('加载 SVG 超时')), RASTER_TIMEOUT_MS);
    image.onload = () => settle();
    image.onerror = () => settle(new Error('浏览器无法解码该 SVG'));
    image.src = src;
  });
}

/** canvas.toBlob 的 Promise 包装；null 结果视为编码失败 */
function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('PNG 编码超时'));
    }, RASTER_TIMEOUT_MS);

    canvas.toBlob((blob) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (blob) resolve(blob);
      else reject(new Error('PNG 编码失败'));
    }, 'image/png');
  });
}

/** 失败原因拼上 foreignObject / 字体提示，引导用户改用 SVG 复制 */
function rasterHint(svg: string, reason: string): string {
  const parts: string[] = [];
  if (/<foreignObject\b/i.test(svg)) {
    parts.push('SVG 含 foreignObject，浏览器光栅化支持有限，请改用「复制为 SVG」');
  } else if (/<text\b/i.test(svg) && /font-family/i.test(svg)) {
    parts.push('若图中文字缺失，多为系统缺少对应字体，请改用「复制为 SVG」');
  }
  parts.push(`原因：${reason}`);
  return parts.join('；').slice(0, 500);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return '光栅化失败';
}

// ---------------------------------------------------------------------------
// 剪贴板写入（navigator 优先，execCommand 兜底）
// ---------------------------------------------------------------------------

/** 写入 PNG；先尝试异步剪贴板 API，失败后退化为选中图片 + execCommand('copy') */
async function writePng(blob: Blob): Promise<boolean> {
  if (await writeClipboardItem({ 'image/png': blob })) return true;
  return copyImageViaExecCommand(blob);
}

/** 写入 SVG：矢量 + 纯文本 → HTML + 纯文本 → writeText → textarea + execCommand */
async function writeSvg(svg: string): Promise<boolean> {
  const svgBlob = new Blob([svg], { type: 'image/svg+xml' });
  const textBlob = new Blob([svg], { type: 'text/plain' });
  const htmlBlob = new Blob([buildSvgHtml(svg)], { type: 'text/html' });

  // 部分浏览器不接受 image/svg+xml，会导致整次 write 失败，因此再试一次纯 text/html
  if (await writeClipboardItem({ 'image/svg+xml': svgBlob, 'text/plain': textBlob })) return true;
  if (await writeClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob })) return true;
  if (await writeClipboardText(svg)) return true;
  return copyTextViaExecCommand(svg);
}

/** 让只支持 HTML 粘贴目标（Figma/Illustrator 等）从 data URI 拿到矢量 */
function buildSvgHtml(svg: string): string {
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return `<img src="${dataUri}" alt="PlantUML">`;
}

async function writeClipboardItem(items: Record<string, Blob>): Promise<boolean> {
  const clipboard = getClipboard();
  const Item = getClipboardItemCtor();
  if (!clipboard || typeof clipboard.write !== 'function' || !Item) return false;
  try {
    await clipboard.write([new Item(items)]);
    return true;
  } catch {
    // 权限被拒或 MIME 不受支持：交给下一层兜底
    return false;
  }
}

async function writeClipboardText(text: string): Promise<boolean> {
  const clipboard = getClipboard();
  if (!clipboard || typeof clipboard.writeText !== 'function') return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function getClipboard(): Clipboard | null {
  if (typeof navigator === 'undefined') return null;
  try {
    return navigator.clipboard ?? null;
  } catch {
    // 非安全上下文访问 clipboard 可能直接抛异常
    return null;
  }
}

function getClipboardItemCtor(): typeof ClipboardItem | null {
  // 剪贴板 API 属于当前窗口；纯 Node 环境没有 window，交给调用方走文本兜底
  if (typeof window === 'undefined') return null;
  const ctor = (window as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  return typeof ctor === 'function' ? ctor : null;
}

/** 选中图片后 execCommand('copy')；Chromium 会把选中的 img 作为 PNG 放入剪贴板 */
async function copyImageViaExecCommand(blob: Blob): Promise<boolean> {
  const doc = resolveDocument();
  if (!doc || typeof Image === 'undefined' || typeof doc.execCommand !== 'function' || !doc.body) {
    return false;
  }

  const objectUrl = createBlobUrl(blob);
  if (!objectUrl) return false;

  const host = doc.createElement('div');
  host.className = 'plantuml-offscreen';

  try {
    const image = await loadImage(objectUrl);

    host.appendChild(image);
    doc.body.appendChild(host);
    const range = doc.createRange();
    range.selectNode(image);
    const selection = doc.defaultView?.getSelection() ?? null;
    selection?.removeAllRanges();
    selection?.addRange(range);
    const copied = doc.execCommand('copy');
    selection?.removeAllRanges();
    return copied;
  } catch {
    return false;
  } finally {
    host.remove();
    revokeObjectUrl(objectUrl);
  }
}

/** 临时 textarea + execCommand('copy')，供不支持异步剪贴板 API 的环境使用 */
function copyTextViaExecCommand(text: string): boolean {
  const doc = resolveDocument();
  if (!doc || typeof doc.execCommand !== 'function' || !doc.body) return false;

  const textarea = doc.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'readonly');
  textarea.className = 'plantuml-offscreen';
  doc.body.appendChild(textarea);
  try {
    textarea.select();
    return doc.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

/** 临时节点必须挂在聚焦窗口；缺失 activeDocument 时退回主窗口（测试/非 Obsidian 环境） */
function resolveDocument(): Document | null {
  if (typeof window === 'undefined') return null;
  if (typeof activeDocument !== 'undefined' && activeDocument) return activeDocument;
  return window.document;
}
