/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-14
 * @responsibility 提供插件包的 ESLint 配置，启用 obsidianmd 推荐规则并排除构建产物与 Node 脚本。
 */

import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default defineConfig([
  // main.js、dist 与构建/安装脚本不是插件源码，避免类型工程解析报错。
  globalIgnores(['node_modules', 'dist', 'main.js', 'esbuild.config.mjs', 'scripts/**']),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        // 配置文件本身不在 tsconfig include 中，用默认工程兜底。
        projectService: {
          allowDefaultProject: ['eslint.config.mjs'],
        },
      },
    },
  },
  // 已接受的两项延期告警（与 0.1.2 复审说明同步；此处不关闭规则，保持告警可见）：
  // 1. obsidianmd/settings-tab/prefer-setting-definitions（src/settings.ts）：minAppVersion 仍为
  //    1.4.0，声明式设置 API 需要 1.13.0，提升最低版本前只能使用命令式设置页。
  // 2. @typescript-eslint/no-deprecated 命中的 execCommand（src/export/clipboard.ts）：旧剪贴板
  //    兜底路径，仅在异步 Clipboard API 不可用时启用，Electron 的图片剪贴板仍需它。
  {
    // main.ts 的内联对齐属性固定写主窗口 body，这是插件级外观状态，不能随 popout 焦点漂移；
    // 架构裁定见 market-review-design-review §4.3，故只对本文件关闭该规则，其余文件仍强制 activeDocument。
    files: ['main.ts'],
    rules: {
      'obsidianmd/prefer-active-doc': 'off',
    },
  },
]);
