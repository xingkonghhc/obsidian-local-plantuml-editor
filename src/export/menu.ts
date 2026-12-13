/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 为内联图与浮窗统一挂载右键菜单，提供「复制为 PNG」「复制为 SVG」两个独立动作。
 */

import { Menu, Notice } from 'obsidian';
import type { ExportResult } from '../types';
import { copyPngToClipboard, copySvgToClipboard } from './clipboard';

/** 菜单动作发生时再取 SVG；返回 null 表示当前没有可复制的图 */
export type DiagramSvgProvider = () => string | null | undefined;

/** 可注入的依赖，便于集成测试替换剪贴板与提示实现 */
export interface DiagramMenuDeps {
  copyPng?: (svg: string) => Promise<ExportResult>;
  copySvg?: (svg: string) => Promise<ExportResult>;
  notify?: (message: string, timeoutMs?: number) => void;
}

interface MenuAttachment {
  handler: (event: MouseEvent) => void;
}

/** 每个元素只保留一份监听器，实现注册幂等 */
const attachments = new WeakMap<HTMLElement, MenuAttachment>();

/** 菜单文案；与错误卡片保持同一套中文措辞 */
const MENU_COPY_PNG = '复制为 PNG';
const MENU_COPY_SVG = '复制为 SVG';
const NOTICE_PNG_OK = '已复制为 PNG';
const NOTICE_SVG_OK = '已复制为 SVG';

const NOTICE_OK_MS = 2000;
const NOTICE_FAIL_MS = 5000;

/**
 * 给渲染表面挂载右键菜单。
 * 重复调用会先解绑旧监听器；返回的解绑函数可安全重复调用。
 */
export function attachDiagramMenu(
  el: HTMLElement,
  provider: DiagramSvgProvider,
  deps: DiagramMenuDeps = {},
): () => void {
  if (!el || typeof el.addEventListener !== 'function') return () => {};

  detachDiagramMenu(el);

  const handler = (event: MouseEvent): void => {
    // 必须阻止默认菜单与冒泡，否则系统菜单与 Obsidian 自身菜单会叠加
    event.preventDefault();
    event.stopPropagation();
    showMenu(event, readSvg(provider), deps);
  };

  el.addEventListener('contextmenu', handler);
  attachments.set(el, { handler });

  return () => detachDiagramMenu(el);
}

/**
 * 命令式打开菜单，供已经自行监听 contextmenu 的渲染表面（如 view/inline）回调使用。
 * 同样负责阻止默认菜单，调用方无需重复处理。
 */
export function openDiagramMenu(event: MouseEvent, svg: string | null | undefined, deps: DiagramMenuDeps = {}): void {
  event.preventDefault();
  event.stopPropagation();
  showMenu(event, typeof svg === 'string' && svg.trim() ? svg : null, deps);
}

/** 解绑元素的右键菜单；未挂载时无副作用 */
export function detachDiagramMenu(el: HTMLElement): void {
  const attachment = attachments.get(el);
  if (!attachment) return;
  el.removeEventListener('contextmenu', attachment.handler);
  attachments.delete(el);
}

function showMenu(event: MouseEvent, svg: string | null, deps: DiagramMenuDeps): void {
  const menu = new Menu();

  menu.addItem((item) => {
    item.setTitle(MENU_COPY_PNG).setDisabled(!svg).onClick(() => {
      void runCopy('png', svg, deps);
    });
  });

  menu.addItem((item) => {
    item.setTitle(MENU_COPY_SVG).setDisabled(!svg).onClick(() => {
      void runCopy('svg', svg, deps);
    });
  });

  menu.showAtMouseEvent(event);
}

/** provider 属于外部代码，异常时按「无图」处理，避免右键直接报错 */
function readSvg(provider: DiagramSvgProvider): string | null {
  try {
    const svg = provider();
    return typeof svg === 'string' && svg.trim() ? svg : null;
  } catch {
    return null;
  }
}

async function runCopy(kind: 'png' | 'svg', svg: string | null, deps: DiagramMenuDeps): Promise<void> {
  if (!svg) return;

  const notify = deps.notify ?? defaultNotify;
  const copy = kind === 'png' ? deps.copyPng ?? copyPngToClipboard : deps.copySvg ?? copySvgToClipboard;

  try {
    const result = await copy(svg);
    if (result.ok) {
      notify(kind === 'png' ? NOTICE_PNG_OK : NOTICE_SVG_OK, NOTICE_OK_MS);
      return;
    }
    notify(formatFailure(result), NOTICE_FAIL_MS);
  } catch (error) {
    // 复制函数契约是永不 reject；这里兜底防止异常冒泡到 Obsidian 事件循环
    notify(`复制失败：${errorMessage(error)}`, NOTICE_FAIL_MS);
  }
}

/** 失败提示合并 title/message/detail，确保 foreignObject 等具体原因可见 */
function formatFailure(result: ExportResult): string {
  const error = result.error;
  if (!error) return '复制失败';
  const head = `${error.title}：${error.message}`;
  return error.detail ? `${head}（${error.detail}）` : head;
}

function defaultNotify(message: string, timeoutMs?: number): void {
  new Notice(message, timeoutMs);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return '未知错误';
}
