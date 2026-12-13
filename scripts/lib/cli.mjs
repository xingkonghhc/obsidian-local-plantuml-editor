/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 收敛 install 与 verify 脚本共用的参数解析、路径定位与 npm 调用逻辑。
 */

import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Obsidian 插件发布所需的三个产物，安装与校验脚本共用。 */
export const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];

/** 从 plugin/scripts 下的模块地址回溯插件包根目录。 */
export function resolvePluginRoot(moduleUrl) {
  return resolve(dirname(fileURLToPath(moduleUrl)), "..");
}

/**
 * 判断模块是否被直接执行，避免被 import 时触发主流程。
 */
export function isDirectRun(moduleUrl, argvPath = process.argv[1]) {
  return Boolean(argvPath) && resolve(argvPath) === fileURLToPath(moduleUrl);
}

/** 读取 JSON 文件；解析失败时补上文件路径便于定位。 */
export async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`无法读取或解析 ${path}：${error.message}`);
  }
}

/**
 * 解析命令行参数，未知参数直接报错并附带用法。
 * optionsSpec 形如 { "--vault": { key: "vault", value: true } }，
 * value 为 true 表示必须带取值，否则按开关处理。
 */
export function parseArgs(argv, optionsSpec, usage) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const separator = arg.indexOf("=");
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    const inlineValue = separator === -1 ? undefined : arg.slice(separator + 1);
    const spec = optionsSpec[flag];
    if (!spec) {
      throw new Error(`未知参数：${arg}\n\n${usage}`);
    }
    if (!spec.value) {
      result[spec.key] = true;
      continue;
    }
    let value = inlineValue;
    if (value === undefined) {
      value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`参数 ${flag} 缺少取值\n\n${usage}`);
      }
      index += 1;
    }
    if (!value) {
      throw new Error(`参数 ${flag} 缺少取值\n\n${usage}`);
    }
    result[spec.key] = value;
  }
  return result;
}

/**
 * 同步执行 npm 脚本，输出直接透传到当前终端。
 * Windows 下 npm 需要带 .cmd 后缀并开启 shell，否则 spawnSync 找不到可执行文件。
 */
export function runNpmScript(scriptName, cwd) {
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmCommand, ["run", scriptName], {
    cwd: resolve(cwd),
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) {
    throw new Error(`无法启动 npm run ${scriptName}：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`npm run ${scriptName} 失败（退出码 ${result.status}）`);
  }
}
