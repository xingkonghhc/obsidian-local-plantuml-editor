/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 提供插件自检脚本，校验清单、版本、许可与产物。
 */

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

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
  npm run verify
  npm run verify -- --skip-build

参数：
  --skip-build   跳过 npm run build，直接校验现有产物
  --help, -h     显示帮助

校验内容：
  manifest 必填字段与版本、package.json 版本一致性、GPL-3.0 许可、
  三件产物存在且非空、main.js 语法。
`;

/** manifest 中必须存在且非空的字符串字段。 */
const REQUIRED_FIELDS = ["id", "name", "version", "minAppVersion", "author"];

const failures = [];

// 记录一条通过项。
function pass(label, detail = "") {
  console.log(`✔ ${label}${detail ? `：${detail}` : ""}`);
}

// 记录一条失败项，最后统一汇报。
function fail(label, detail = "") {
  failures.push(label);
  console.error(`✘ ${label}${detail ? `：${detail}` : ""}`);
}

// 校验 manifest 必填字段与桌面端标记。
function checkManifest(manifest) {
  for (const field of REQUIRED_FIELDS) {
    const value = manifest[field];
    if (typeof value === "string" && value.trim()) {
      pass(`manifest.${field}`, value);
    } else {
      fail(`manifest.${field} 缺失或为空`);
    }
  }
  if (manifest.isDesktopOnly === true) {
    pass("manifest.isDesktopOnly", "true");
  } else {
    fail("manifest.isDesktopOnly 应为 true");
  }
}

// 校验产物存在且非空。
function checkArtifacts() {
  for (const name of PLUGIN_FILES) {
    const path = join(pluginRoot, name);
    const size = existsSync(path) ? statSync(path).size : 0;
    if (size > 0) {
      pass(`产物 ${name}`, `${size} 字节`);
    } else {
      fail(`产物 ${name} 缺失或为空`);
    }
  }
}

// 调用 node --check 校验 main.js 语法。
function checkSyntax() {
  const mainPath = join(pluginRoot, "main.js");
  if (!existsSync(mainPath)) return;
  const result = spawnSync(process.execPath, ["--check", mainPath], { encoding: "utf8" });
  if (result.status === 0) {
    pass("main.js 语法检查", "node --check");
  } else {
    fail("main.js 语法检查", (result.stderr || "").trim().split("\n").slice(-3).join(" | "));
  }
}

async function main() {
  const options = parseArgs(
    process.argv.slice(2),
    {
      "--skip-build": { key: "skipBuild" },
      "--help": { key: "help" },
      "-h": { key: "help" },
    },
    USAGE,
  );
  if (options.help) {
    console.log(USAGE);
    return;
  }

  if (options.skipBuild) {
    console.log("· 跳过构建（--skip-build）");
  } else {
    console.log(`→ 在 ${pluginRoot} 执行 npm run build`);
    try {
      runNpmScript("build", pluginRoot);
      pass("构建", "npm run build");
    } catch (error) {
      fail("构建", error.message);
      console.error(`\n✘ 校验失败：${failures.length} 项`);
      process.exitCode = 1;
      return;
    }
  }

  const manifest = await readJsonFile(join(pluginRoot, "manifest.json"));
  const pkg = await readJsonFile(join(pluginRoot, "package.json"));
  checkManifest(manifest);

  if (pkg.version === manifest.version) {
    pass("版本一致", `${manifest.version}`);
  } else {
    fail("版本不一致", `package.json ${pkg.version} ≠ manifest.json ${manifest.version}`);
  }

  const license = await readFile(join(pluginRoot, "LICENSE"), "utf8");
  if (license.includes("GNU GENERAL PUBLIC LICENSE") && license.includes("Version 3")) {
    pass("许可 LICENSE", "GPL-3.0");
  } else {
    fail("许可 LICENSE 不是 GPL-3.0 全文");
  }
  if (typeof pkg.license === "string" && pkg.license.startsWith("GPL-3.0")) {
    pass("许可 package.json", pkg.license);
  } else {
    fail("package.json license 应为 GPL-3.0");
  }

  checkArtifacts();
  checkSyntax();

  if (failures.length > 0) {
    console.error(`\n✘ 校验失败：${failures.length} 项（${failures.join("、")}）`);
    process.exitCode = 1;
    return;
  }

  console.log(`\nPASS ${manifest.name} ${manifest.version}`);
  console.log(`  id=${manifest.id} minAppVersion=${manifest.minAppVersion} desktopOnly=${manifest.isDesktopOnly}`);
  console.log(`  三件产物齐全，版本一致，许可 GPL-3.0，main.js 语法有效。`);
}

if (isDirectRun(import.meta.url)) {
  main().catch((error) => {
    console.error(`✘ ${error.message}`);
    process.exitCode = 1;
  });
}
