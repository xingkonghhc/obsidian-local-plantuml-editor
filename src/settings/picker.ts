/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供桌面端 jar 文件选择：优先 Electron dialog，失败后退回隐藏 input 或手动输入。
 */

/** 选择结果；unavailable 表示两条自动路径都失败，由设置页提示手动粘贴 */
export type PickJarResult =
  | { status: 'picked'; path: string }
  | { status: 'canceled' }
  | { status: 'unavailable'; reason: string };

interface ElectronDialogResult {
  canceled?: boolean;
  filePaths?: string[];
}

interface ElectronDialogLike {
  showOpenDialog(options: {
    title?: string;
    properties?: string[];
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<ElectronDialogResult>;
}

interface ElectronLike {
  remote?: { dialog?: ElectronDialogLike };
  dialog?: ElectronDialogLike;
  webUtils?: { getPathForFile?: (file: File) => string };
}

/** 读取 Electron 模块；不可用时返回 null，由调用方退化为手动输入 */
function getElectron(): ElectronLike | null {
  const win = window as Window & { require?: (id: string) => unknown };
  if (typeof win.require !== 'function') return null;
  try {
    return win.require('electron') as ElectronLike;
  } catch {
    return null;
  }
}

/**
 * 选择 jar 文件：
 * 1. Electron dialog（remote 或 app 级 dialog）；
 * 2. 失败则用隐藏 file input 兜底；
 * 3. 仍拿不到绝对路径时返回 unavailable，由设置页提示手动粘贴。
 */
export async function pickJarFile(isDesktop: boolean): Promise<PickJarResult> {
  if (!isDesktop) {
    return { status: 'unavailable', reason: '移动端无法选择本地文件' };
  }

  const fromDialog = await pickWithElectronDialog();
  if (fromDialog.status !== 'unavailable') return fromDialog;
  return pickWithFileInput();
}

async function pickWithElectronDialog(): Promise<PickJarResult> {
  const electron = getElectron();
  const dialog = electron?.remote?.dialog ?? electron?.dialog;
  if (!dialog || typeof dialog.showOpenDialog !== 'function') {
    return { status: 'unavailable', reason: '当前环境不提供系统文件选择器' };
  }

  try {
    const result = await dialog.showOpenDialog({
      title: '选择 plantuml.jar',
      properties: ['openFile'],
      filters: [{ name: 'PlantUML', extensions: ['jar'] }],
    });
    if (result.canceled) return { status: 'canceled' };
    const picked = result.filePaths?.[0];
    return picked
      ? { status: 'picked', path: picked }
      : { status: 'unavailable', reason: '未获取到文件路径' };
  } catch (error) {
    return { status: 'unavailable', reason: errorMessage(error) };
  }
}

/** 兜底：隐藏的 file input；Electron 下通过 webUtils 或 file.path 取绝对路径 */
function pickWithFileInput(): Promise<PickJarResult> {
  return new Promise((resolve) => {
    const doc = resolveDocument();
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = '.jar';
    input.className = 'plantuml-file-input';

    const cleanup = (result: PickJarResult): void => {
      input.remove();
      resolve(result);
    };

    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) {
        cleanup({ status: 'canceled' });
        return;
      }
      const path = resolveFilePath(file);
      cleanup(
        path
          ? { status: 'picked', path }
          : { status: 'unavailable', reason: '无法读取文件的绝对路径' },
      );
    });
    input.addEventListener('cancel', () => cleanup({ status: 'canceled' }));

    doc.body.appendChild(input);
    input.click();
  });
}

/** 隐藏 input 必须落在聚焦窗口；缺失 activeDocument 时退回主窗口（测试/非 Obsidian 环境） */
function resolveDocument(): Document {
  if (typeof activeDocument !== 'undefined' && activeDocument) return activeDocument;
  return window.document;
}

/** 从 File 对象解析绝对路径；取不到时返回 null，由用户手动粘贴 */
function resolveFilePath(file: File): string | null {
  const direct = (file as File & { path?: string }).path;
  if (typeof direct === 'string' && direct.length > 0) return direct;

  const electron = getElectron();
  const getPathForFile = electron?.webUtils?.getPathForFile;
  if (typeof getPathForFile === 'function') {
    try {
      return getPathForFile(file) || null;
    } catch {
      return null;
    }
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
