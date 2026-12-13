/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-13
 * @responsibility 渲染「检测环境」区域的 Java / jar 诊断结果与空闲、进行中状态。
 */

import type { EnvironmentProbe, JavaProbe, JavaProbeState, JarProbe } from './probe';

// 本模块只负责把探测结果写成 DOM，不执行探测、不读写设置。

/** 诊断行的语义色调 */
type Tone = 'ok' | 'warn' | 'error';

/** 追加一行「标签：值」 */
function appendLine(container: HTMLElement, label: string, value: string, tone: Tone): void {
  const line = container.createDiv({ cls: 'plantuml-settings-diagnostics-line' });
  line.createSpan({ text: `${label}：` });
  const cls = tone === 'ok' ? 'mod-success' : tone === 'warn' ? 'mod-warning' : 'mod-error';
  line.createSpan({ cls, text: value });
}

/** 追加一段说明文字 */
function appendNote(container: HTMLElement, text: string): void {
  container.createEl('div', { cls: 'setting-item-description', text });
}

/** 渲染 Java 探测结果 */
function renderJava(element: HTMLElement, java: JavaProbe): void {
  if (java.found) {
    const version = java.version ? `Java ${java.version}` : '已找到（无法解析版本）';
    appendLine(element, 'Java', version, java.warning ? 'warn' : 'ok');
    if (java.warning) appendNote(element, java.warning);
    return;
  }

  const labels: Record<JavaProbeState, string> = {
    ok: '可用',
    missing: '未找到',
    'not-executable': '已找到但无法执行',
    timeout: '检测超时',
    failed: '检测失败',
  };
  const detail = java.error ? `：${java.error}` : '';
  appendLine(element, 'Java', `${labels[java.state]}（${java.command}）${detail}`, 'error');

  if (java.state === 'missing') {
    appendNote(element, '请安装 JRE 11 或更高版本（推荐 17），或在“Java 可执行文件路径”填写完整路径；保存后会自动重试。');
    appendNote(element, '常见路径：/usr/bin/java、/opt/homebrew/opt/openjdk/bin/java、C:\\Program Files\\Java\\jdk-17\\bin\\java.exe');
    appendNote(element, 'macOS 从 Finder/Dock 启动时 PATH 可能不包含 JDK，建议直接填写 java 的完整路径。');
  } else if (java.state === 'not-executable') {
    appendNote(element, '请检查文件权限（macOS/Linux 可执行 chmod +x），或改填其他 java 路径。');
  }
}

/** 渲染 jar 探测结果 */
function renderJar(element: HTMLElement, jar: JarProbe): void {
  if (!jar.configured) {
    appendLine(element, 'jar', '未配置，已跳过渲染与版本校验', 'warn');
    appendNote(element, '请在上方“PlantUML jar 路径”选择或粘贴 plantuml.jar；插件不会自动下载 jar。');
    return;
  }

  if (!jar.ok) {
    const value = jar.exists
      ? `不可用：${jar.error ?? '未知原因'}`
      : `文件不存在，未尝试渲染：${jar.path}`;
    appendLine(element, 'jar', value, 'error');
    appendNote(element, '请确认路径正确；含空格或中文的路径可直接使用，无需转义或引号。');
    return;
  }

  const size = formatSize(jar.size);
  const summary = jar.version ? `PlantUML ${jar.version}（${size}）` : `文件可用（${size}）`;
  appendLine(element, 'jar', summary, jar.error ? 'warn' : 'ok');

  if (!jar.attempted) {
    appendNote(element, `未执行 jar 版本校验：${jar.error ?? '需要可用的 Java。'}`);
  } else if (jar.error) {
    appendNote(element, `版本校验未通过：${jar.error}`);
  }
}

/** 渲染空闲提示 */
export function renderDiagnosticsIdle(element: HTMLElement | null, jarPath: string): void {
  if (!element) return;
  element.empty();
  appendNote(
    element,
    jarPath
      ? '尚未检测。点击“检测环境”验证 Java 与 jar 是否可用。'
      : '尚未检测，且未配置 jar，不会尝试渲染。点击“检测环境”验证 Java 环境。',
  );
}

/** 渲染检测进行中提示 */
export function renderDiagnosticsBusy(element: HTMLElement | null): void {
  if (!element) return;
  element.empty();
  appendNote(element, '正在检测 Java 与 jar…');
}

/** 渲染检测流程自身的异常 */
export function renderDiagnosticsFatal(element: HTMLElement | null, message: string): void {
  if (!element) return;
  element.empty();
  appendLine(element, '检测', `失败：${message}`, 'error');
}

/** 渲染完整的探测结果 */
export function renderDiagnostics(element: HTMLElement | null, probe: EnvironmentProbe): void {
  if (!element) return;
  element.empty();
  appendLine(element, '环境', probe.ok ? '可用' : '不可用', probe.ok ? 'ok' : 'error');
  renderJava(element, probe.java);
  renderJar(element, probe.jar);
}

/** 人类可读的文件大小 */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
