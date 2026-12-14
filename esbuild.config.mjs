/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 提供 esbuild 构建脚本，把 main.ts 打包为 Obsidian 可加载的 main.js。
 */

import esbuild from 'esbuild';
import process from 'node:process';
import { builtinModules } from 'node:module';

const production = process.argv[2] === 'production';

// Node 内置模块及其 node: 前缀形式一律保持 external，由 Electron 运行时提供；
// obsidian / electron / CodeMirror 同理由宿主提供。内置模块清单直接取自 node:module，
// 不再依赖第三方包 builtin-modules。
const external = [
  'obsidian',
  'electron',
  '@codemirror/state',
  '@codemirror/view',
  '@codemirror/*',
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
];

const context = await esbuild.context({
  entryPoints: ['main.ts'],
  outfile: 'main.js',
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'es2020',
  external,
  logLevel: 'info',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  minify: production,
});

if (production) {
  // 生产构建：一次性打包后立即释放上下文
  await context.rebuild();
  await context.dispose();
} else {
  // 开发构建：监听文件变化并持续重建
  await context.watch();
}
