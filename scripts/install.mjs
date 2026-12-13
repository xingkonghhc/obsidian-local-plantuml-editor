/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供插件安装脚本，构建后把三件产物复制到指定 Vault。
 */

import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  isDirectRun,
  parseArgs,
  PLUGIN_FILES,
  readJsonFile,
  resolvePluginRoot,
  runNpmScript,
} from "./lib/cli.mjs";

const pluginRoot = resolvePluginRoot(import.meta.url);

const USAGE = `用法：
  npm run install -- --vault "/path/to/vault"
  npm run install -- --vault "/path/to/vault" --config-dir ".obsidian"
  OBSIDIAN_VAULT="/path/to/vault" npm run install

参数：
  --vault <path>        Obsidian Vault 根目录，也可以直接传配置目录
  --config-dir <name>   配置目录，默认 .obsidian
  --help, -h            显示帮助

环境变量：
  OBSIDIAN_VAULT        Vault 根目录，等价于 --vault
  OBSIDIAN_CONFIG_DIR   配置目录，等价于 --config-dir

说明：
  脚本先在插件包内执行 npm run build，再把 main.js、manifest.json、
  styles.css 复制到 <configRoot>/plugins/<manifest.id>；路径含空格或
  中文时无需额外处理，直接用引号包住参数即可。
`;

// 目标目录：--vault 指向配置目录本身时不再重复拼接配置目录名。
function resolvePluginTarget(vault, configDir, pluginId) {
  const vaultRoot = resolve(vault);
  const configRoot = basename(vaultRoot) === configDir ? vaultRoot : join(vaultRoot, configDir);
  return join(configRoot, "plugins", pluginId);
}

// 复制前确认产物存在且非空，避免把空文件装进 Vault。
function assertFilesReady(sourceDir) {
  for (const name of PLUGIN_FILES) {
    const path = join(sourceDir, name);
    if (!existsSync(path) || statSync(path).size === 0) {
      throw new Error(`构建产物缺失或为空：${path}，请先运行 npm run build`);
    }
  }
}

async function main() {
  const options = parseArgs(
    process.argv.slice(2),
    {
      "--vault": { key: "vault", value: true },
      "--config-dir": { key: "configDir", value: true },
      "--help": { key: "help" },
      "-h": { key: "help" },
    },
    USAGE,
  );
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const vault = options.vault || process.env.OBSIDIAN_VAULT;
  if (!vault) {
    // npm install 也会触发名为 install 的生命周期脚本，此时只提示不报错。
    if (process.env.npm_command === "install") {
      console.log("检测到 npm install 生命周期调用，跳过插件安装。");
      console.log('安装插件请运行：npm run install -- --vault "/path/to/vault"');
      return;
    }
    throw new Error(`缺少安装目录，请传 --vault 或设置 OBSIDIAN_VAULT\n\n${USAGE}`);
  }

  const configDir = options.configDir || process.env.OBSIDIAN_CONFIG_DIR || ".obsidian";
  if (!configDir.trim() || configDir.includes("/") || configDir.includes("\\")) {
    throw new Error(`配置目录应为目录名而非路径：${configDir}`);
  }

  const manifest = await readJsonFile(join(pluginRoot, "manifest.json"));
  if (!manifest.id) {
    throw new Error("manifest.json 缺少 id 字段，无法确定插件目录名");
  }

  const target = resolvePluginTarget(vault, configDir, manifest.id);

  console.log(`→ 在 ${pluginRoot} 执行 npm run build`);
  runNpmScript("build", pluginRoot);

  assertFilesReady(pluginRoot);
  await mkdir(target, { recursive: true });
  for (const name of PLUGIN_FILES) {
    await copyFile(join(pluginRoot, name), join(target, name));
  }

  console.log(`✔ 已安装 ${manifest.name || manifest.id} ${manifest.version || ""} -> ${target}`);
  console.log(`  文件：${PLUGIN_FILES.join("、")}`);
  console.log("  下一步：在 Obsidian「设置 → 第三方插件」中启用插件。");
  console.log("  若 Obsidian 已在运行，按 Ctrl/Cmd + R 重新加载。");
}

if (isDirectRun(import.meta.url)) {
  main().catch((error) => {
    console.error(`✘ ${error.message}`);
    process.exitCode = 1;
  });
}
