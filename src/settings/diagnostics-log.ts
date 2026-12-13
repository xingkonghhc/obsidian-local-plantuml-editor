/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供诊断日志文件在系统文件管理器中的打开能力，并为不可用环境提供路径提示。
 */

import { Notice } from 'obsidian';

// 本模块只负责打开已存在的本地日志文件，不写入、不清空日志。

interface ElectronShellLike {
  openPath?(path: string): Promise<string>;
}

interface ElectronLike {
  shell?: ElectronShellLike;
}

/** 读取 Electron 模块；不可用时返回 null */
function getElectron(): ElectronLike | null {
  const win = window as Window & { require?: (id: string) => unknown };
  if (typeof win.require !== 'function') return null;
  try {
    return win.require('electron') as ElectronLike;
  } catch {
    return null;
  }
}

/** 用系统默认程序打开日志；失败时只提示路径，不抛错 */
export async function openLogFile(filePath: string): Promise<void> {
  if (!filePath) {
    new Notice('诊断日志路径不可用：插件目录尚未就绪。');
    return;
  }

  const shell = getElectron()?.shell;
  if (shell?.openPath) {
    try {
      const error = await shell.openPath(filePath);
      if (!error) return;
    } catch {
      // 继续尝试浏览器方式打开
    }
  }

  try {
    window.open(`file://${encodeURI(filePath)}`);
  } catch {
    new Notice(`诊断日志路径：${filePath}`);
  }
}
