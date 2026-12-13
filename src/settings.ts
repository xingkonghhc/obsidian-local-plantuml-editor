/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现设置页：配置 jar/java 路径、预览模式、语法高亮与代码补全开关，触发环境检测并广播设置变更。
 */

import { Notice, Platform, PluginSettingTab, Setting } from 'obsidian';
import type { ButtonComponent, Plugin, TextComponent } from 'obsidian';
import { NodeFileProbe } from './render/probe';
import type { FileProbe } from './render/probe';
import { NodeProcessRunner } from './render/process';
import { DEFAULT_SETTINGS } from './types';
import type { PlantumlSettings, PreviewMode, ProcessRunner } from './types';
import { isHighlightEnabled, refreshPlantumlHighlight, registerPlantumlHighlight, type EditorSettings } from './editor/highlight';
import {
  readCompletionSettings, refreshPlantumlCompletion, registerPlantumlCompletion,
  type CompletionSettings,
} from './editor/completion';
import { pickJarFile } from './settings/picker';
import { detectEnvironment } from './settings/probe';
import type { EnvironmentProbe, JavaProbe, JavaProbeState, JarProbe } from './settings/probe';

export { detectEnvironment } from './settings/probe';
export type {
  DetectEnvironmentOptions,
  EnvironmentProbe,
  JavaProbe,
  JavaProbeState,
  JarProbe,
} from './settings/probe';

/** 设置页使用的完整设置：基础设置、语法高亮与代码补全开关 */
type PageSettings = EditorSettings & CompletionSettings;
/** 设置页依赖；未注入的项使用桌面端默认实现，测试可全部替换 */
export interface SettingsPageDeps {
  /** 进程启动器；「检测环境」用它执行 java/jar 版本探测 */
  processRunner?: ProcessRunner;
  /**
   * 渲染相关设置变更回调。主程序据此重启/重建 renderer，并通知已打开视图切换呈现方式。
   * 仅在路径或预览模式变化时触发；语法高亮与代码补全由本模块自行重配，不重启渲染进程。
   */
  onSettingsChange?: (next: PlantumlSettings, prev: PlantumlSettings) => void | Promise<void>;
  /** 文件探测；测试注入以避免真实读盘 */
  fileProbe?: FileProbe;
  /** 是否桌面端；默认 Platform.isDesktopApp，移动端不提供文件选择器 */
  isDesktop?: boolean;
}

// ---------------------------------------------------------------------------
// 设置页
// ---------------------------------------------------------------------------

class LocalPlantumlSettingTab extends PluginSettingTab {
  private readonly plugin: Plugin;
  private readonly deps: SettingsPageDeps;
  private readonly processRunner: ProcessRunner;
  private readonly fileProbe: FileProbe;
  private readonly isDesktop: boolean;

  private jarInput: TextComponent | null = null;
  private javaInput: TextComponent | null = null;
  private detectButton: ButtonComponent | null = null;
  private diagnosticsEl: HTMLElement | null = null;
  private jarStatusEl: HTMLElement | null = null;
  private detecting = false;
  private jarStatusSeq = 0;

  constructor(plugin: Plugin, deps: SettingsPageDeps) {
    super(plugin.app, plugin);
    this.plugin = plugin;
    this.deps = deps;
    this.processRunner = deps.processRunner ?? new NodeProcessRunner();
    this.fileProbe = deps.fileProbe ?? new NodeFileProbe();
    this.isDesktop = deps.isDesktop ?? Platform.isDesktopApp;
  }

  override display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const settings = readSettings(this.plugin.settings);

    // A. 渲染环境
    new Setting(containerEl).setName('渲染环境').setHeading();

    const jarSetting = new Setting(containerEl)
      .setName('PlantUML jar 路径')
      .setDesc('选择或粘贴 plantuml.jar 的完整路径；插件不会自动下载或打包 jar。路径可包含空格与中文。');
    this.jarStatusEl = jarSetting.descEl.createDiv({ cls: 'plantuml-settings-status' });
    jarSetting
      .addText((text) => {
        this.jarInput = text;
        text
          .setPlaceholder('/path/to/plantuml.jar')
          .setValue(settings.jarPath);
        // 失焦时提交，避免每敲一个字符就重启渲染器
        text.inputEl.addEventListener('blur', () => {
          void this.commitPaths();
        });
      })
      .addButton((button) => {
        button.setButtonText('选择文件').onClick(() => {
          void this.chooseJarFile();
        });
      });

    new Setting(containerEl)
      .setName('Java 可执行文件路径')
      .setDesc('留空则使用 PATH 中的 java。若 Obsidian 找不到 Java，请填写完整路径，例如 /usr/bin/java。')
      .addText((text) => {
        this.javaInput = text;
        text
          .setPlaceholder('留空则使用 PATH 中的 java')
          .setValue(settings.javaPath);
        text.inputEl.addEventListener('blur', () => {
          void this.commitPaths();
        });
      });

    new Setting(containerEl)
      .setName('检测环境')
      .setDesc('执行 java -version 与 java -jar plantuml.jar -version；只做探测，不启动渲染进程。')
      .addButton((button) => {
        this.detectButton = button;
        button
          .setButtonText('检测环境')
          .setCta()
          .onClick(() => {
            void this.runDetection();
          });
      });

    this.diagnosticsEl = containerEl.createDiv({ cls: 'plantuml-settings-diagnostics' });
    this.renderIdle(settings);

    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: '渲染完全在本机进行，不联网。常驻 Java 进程约占用 100–200MB 内存。',
    });

    // B. 预览
    new Setting(containerEl).setName('预览').setHeading();

    new Setting(containerEl)
      .setName('预览模式')
      .setDesc('浮窗模式：光标在代码块内时在浮窗中边写边看；原生模式：光标离开代码块后在内联位置显示。')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('floating', '浮窗模式')
          .addOption('native', '原生模式')
          .setValue(settings.previewMode)
          .onChange((value) => {
            void this.commit({ previewMode: toPreviewMode(value) });
          });
      });

    new Setting(containerEl).setName('编辑器').setHeading();
    this.addEditorToggle(containerEl, '语法高亮', '为 plantuml/puml 围栏内的关键字、类型、箭头等着色；关闭后移除全部装饰。',
      settings.highlightEnabled, (value) => { void this.commit({ highlightEnabled: value }); });
    this.addEditorToggle(containerEl, '代码补全', '在 plantuml/puml 围栏内提示关键字、片段、别名与 skinparam 参数；关闭后不注册补全扩展。',
      settings.completionEnabled, (value) => { void this.commit({ completionEnabled: value }); });
    this.addEditorToggle(containerEl, '自动弹出补全', '输入时自动显示候选；关闭后仍可用 Ctrl+Space 手动触发。',
      settings.completionAuto, (value) => { void this.commit({ completionAuto: value }); });

    void this.refreshJarStatus();
  }
  /** 渲染布尔开关；addToggle 在旧版宿主或测试桩中可能缺失，缺失时跳过 */
  private addEditorToggle(
    containerEl: HTMLElement,
    name: string,
    desc: string,
    value: boolean,
    onChange: (value: boolean) => void,
  ): void {
    new Setting(containerEl).setName(name).setDesc(desc)
      .addToggle?.((toggle) => toggle.setValue(value).onChange(onChange));
  }
  override hide(): void {
    if (this.jarInput || this.javaInput) {
      void this.commitPaths();
    }
    super.hide();
  }

  /** 保存文本输入框中的路径；空字符串表示未配置 jar 或使用 PATH 中的 java */
  private async commitPaths(): Promise<void> {
    const persisted = readSettings(this.plugin.settings);
    const jarPath = (this.jarInput?.getValue() ?? persisted.jarPath).trim();
    const javaPath = (this.javaInput?.getValue() ?? persisted.javaPath).trim();
    await this.commit({ jarPath, javaPath });
    void this.refreshJarStatus();
  }

  /**
   * 合并写入并持久化设置。
   * 路径或预览模式变化时调用 onSettingsChange；高亮/补全开关只重配编辑器扩展。
   */
  private async commit(patch: Partial<PageSettings>): Promise<void> {
    const previous = readSettings(this.plugin.settings);
    const next = normalizeSettings({ ...previous, ...patch });
    if (sameSettings(previous, next)) return;

    this.plugin.settings = next;
    try {
      await this.persist();
    } catch (error) {
      this.plugin.settings = previous;
      new Notice(`设置保存失败：${errorMessage(error)}`);
      return;
    }

    const affectsRendering = previous.jarPath !== next.jarPath
      || previous.javaPath !== next.javaPath
      || previous.previewMode !== next.previewMode;
    if (affectsRendering) {
      try {
        await this.deps.onSettingsChange?.(next, previous);
      } catch (error) {
        // 设置已经成功落盘，不能回滚；提示用户再次保存或重启插件
        new Notice(`设置已保存，但重新加载渲染服务失败：${errorMessage(error)}`);
      }
    }

    if (next.highlightEnabled !== previous.highlightEnabled) {
      refreshPlantumlHighlight(this.plugin);
    }
    if (next.completionEnabled !== previous.completionEnabled || next.completionAuto !== previous.completionAuto) {
      refreshPlantumlCompletion(this.plugin);
    }
  }

  private async persist(): Promise<void> {
    const host = this.plugin as Plugin & { saveSettings?: () => Promise<void> };
    if (typeof host.saveSettings === 'function') {
      await host.saveSettings();
      return;
    }
    await this.plugin.saveData(this.plugin.settings);
  }

  private async chooseJarFile(): Promise<void> {
    const result = await pickJarFile(this.isDesktop);
    if (result.status === 'canceled') return;
    if (result.status === 'unavailable') {
      new Notice(`无法选择文件：${result.reason}。请手动粘贴 plantuml.jar 路径。`);
      return;
    }
    this.jarInput?.setValue(result.path);
    await this.commit({ jarPath: result.path });
    void this.refreshJarStatus();
  }

  /** 用当前输入框内容探测（无需先保存设置） */
  private async runDetection(): Promise<void> {
    if (this.detecting) return;
    this.detecting = true;
    this.detectButton?.setDisabled(true).setButtonText('检测中…');
    this.renderBusy();

    try {
      const persisted = readSettings(this.plugin.settings);
      const probe = await detectEnvironment(this.processRunner, {
        javaPath: this.javaInput?.getValue() ?? persisted.javaPath,
        jarPath: this.jarInput?.getValue() ?? persisted.jarPath,
        fileProbe: this.fileProbe,
      });
      this.renderProbe(probe);
    } catch (error) {
      // detectEnvironment 设计为不抛；这里是最后的防御，保证界面不崩
      this.renderFatal(errorMessage(error));
    } finally {
      this.detecting = false;
      this.detectButton?.setDisabled(false).setButtonText('检测环境');
    }
  }

  /** 只更新 jar 行尾状态；不执行 java，测试中注入 fileProbe 即可完全隔离文件系统 */
  private async refreshJarStatus(): Promise<void> {
    const element = this.jarStatusEl;
    if (!element) return;

    const seq = ++this.jarStatusSeq;
    const persisted = readSettings(this.plugin.settings);
    const path = (this.jarInput?.getValue() ?? persisted.jarPath).trim();
    if (!path) {
      element.setText('状态：未配置');
      return;
    }

    element.setText('状态：检查中…');
    const info = await this.fileProbe.stat(path);
    if (seq !== this.jarStatusSeq) return;
    let status = `状态：可用（${formatSize(info.size)}）`;
    if (!info.exists) status = '状态：文件不存在';
    else if (!info.isFile) status = '状态：路径不是文件';
    else if (info.size <= 0) status = '状态：文件为空';
    element.setText(status);
  }

  private renderIdle(settings: PlantumlSettings): void {
    const element = this.diagnosticsEl;
    if (!element) return;
    element.empty();
    element.createEl('div', {
      cls: 'setting-item-description',
      text: settings.jarPath
        ? '尚未检测。点击“检测环境”验证 Java 与 jar 是否可用。'
        : '尚未检测，且未配置 jar，不会尝试渲染。点击“检测环境”验证 Java 环境。',
    });
  }

  private renderBusy(): void {
    const element = this.diagnosticsEl;
    if (!element) return;
    element.empty();
    element.createEl('div', { cls: 'setting-item-description', text: '正在检测 Java 与 jar…' });
  }
  private renderFatal(message: string): void {
    const element = this.diagnosticsEl;
    if (!element) return;
    element.empty();
    this.appendLine(element, '检测', `失败：${message}`, 'error');
  }
  private renderProbe(probe: EnvironmentProbe): void {
    const element = this.diagnosticsEl;
    if (!element) return;
    element.empty();
    this.appendLine(element, '环境', probe.ok ? '可用' : '不可用', probe.ok ? 'ok' : 'error');
    this.renderJava(probe.java);
    this.renderJar(probe.jar);
  }

  private renderJava(java: JavaProbe): void {
    const element = this.diagnosticsEl;
    if (!element) return;

    if (java.found) {
      const version = java.version ? `Java ${java.version}` : '已找到（无法解析版本）';
      this.appendLine(element, 'Java', version, java.warning ? 'warn' : 'ok');
      if (java.warning) {
        element.createEl('div', { cls: 'setting-item-description', text: java.warning });
      }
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
    this.appendLine(element, 'Java', `${labels[java.state]}（${java.command}）${detail}`, 'error');

    if (java.state === 'missing') {
      element.createEl('div', {
        cls: 'setting-item-description',
        text: '请安装 JRE 11 或更高版本（推荐 17），或在“Java 可执行文件路径”填写完整路径；保存后会自动重试。',
      });
      element.createEl('div', {
        cls: 'setting-item-description',
        text: '常见路径：/usr/bin/java、/opt/homebrew/opt/openjdk/bin/java、C:\\Program Files\\Java\\jdk-17\\bin\\java.exe',
      });
      element.createEl('div', {
        cls: 'setting-item-description',
        text: 'macOS 从 Finder/Dock 启动时 PATH 可能不包含 JDK，建议直接填写 java 的完整路径。',
      });
    } else if (java.state === 'not-executable') {
      element.createEl('div', {
        cls: 'setting-item-description',
        text: '请检查文件权限（macOS/Linux 可执行 chmod +x），或改填其他 java 路径。',
      });
    }
  }

  private renderJar(jar: JarProbe): void {
    const element = this.diagnosticsEl;
    if (!element) return;

    if (!jar.configured) {
      this.appendLine(element, 'jar', '未配置，已跳过渲染与版本校验', 'warn');
      element.createEl('div', {
        cls: 'setting-item-description',
        text: '请在上方“PlantUML jar 路径”选择或粘贴 plantuml.jar；插件不会自动下载 jar。',
      });
      return;
    }

    if (!jar.ok) {
      const value = jar.exists
        ? `不可用：${jar.error ?? '未知原因'}`
        : `文件不存在，未尝试渲染：${jar.path}`;
      this.appendLine(element, 'jar', value, 'error');
      element.createEl('div', {
        cls: 'setting-item-description',
        text: '请确认路径正确；含空格或中文的路径可直接使用，无需转义或引号。',
      });
      return;
    }

    const size = formatSize(jar.size);
    const summary = jar.version ? `PlantUML ${jar.version}（${size}）` : `文件可用（${size}）`;
    this.appendLine(element, 'jar', summary, jar.error ? 'warn' : 'ok');

    if (!jar.attempted) {
      element.createEl('div', {
        cls: 'setting-item-description',
        text: `未执行 jar 版本校验：${jar.error ?? '需要可用的 Java。'}`,
      });
    } else if (jar.error) {
      element.createEl('div', {
        cls: 'setting-item-description',
        text: `版本校验未通过：${jar.error}`,
      });
    }
  }

  private appendLine(
    container: HTMLElement,
    label: string,
    value: string,
    tone: 'ok' | 'warn' | 'error',
  ): void {
    const line = container.createDiv({ cls: 'plantuml-settings-diagnostics-line' });
    line.createSpan({ text: `${label}：` });
    const cls = tone === 'ok' ? 'mod-success' : tone === 'warn' ? 'mod-warning' : 'mod-error';
    line.createSpan({ cls, text: value });
  }
}

// ---------------------------------------------------------------------------
// 注册与工具函数
// ---------------------------------------------------------------------------

/**
 * 注册设置页（可注入 ProcessRunner、FileProbe 与变更回调）。
 * 主程序完成依赖装配后应调用本函数；registerSettings 是模块契约的兼容入口。
 */
export function registerSettingsWithDeps(plugin: Plugin, deps: SettingsPageDeps = {}): void {
  // 高亮与补全扩展随设置模块一起装配，main.ts 只需保留现有 registerSettings 调用
  registerPlantumlHighlight(plugin);
  registerPlantumlCompletion(plugin);
  plugin.addSettingTab(new LocalPlantumlSettingTab(plugin, deps));
}

/** 模块统一注册入口；可传依赖，未注入时使用桌面端默认实现 */
export function registerSettings(plugin: Plugin, deps: SettingsPageDeps = {}): void {
  registerSettingsWithDeps(plugin, deps);
}

/** 读取插件设置并纠正非法值；plugin.settings 在骨架期是 unknown */
function readSettings(raw: unknown): PageSettings {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<PlantumlSettings>;
  return normalizeSettings({
    jarPath: typeof source.jarPath === 'string' ? source.jarPath : DEFAULT_SETTINGS.jarPath,
    javaPath: typeof source.javaPath === 'string' ? source.javaPath : DEFAULT_SETTINGS.javaPath,
    previewMode: toPreviewMode(source.previewMode),
    highlightEnabled: isHighlightEnabled(source),
    ...readCompletionSettings(source),
  });
}

/** 归一化：去掉路径首尾空白（内部空格/中文保留），枚举值回落到 floating */
function normalizeSettings(settings: PageSettings): PageSettings {
  return {
    jarPath: settings.jarPath.trim(),
    javaPath: settings.javaPath.trim(),
    previewMode: toPreviewMode(settings.previewMode),
    highlightEnabled: isHighlightEnabled(settings),
    ...readCompletionSettings(settings),
  };
}

function toPreviewMode(value: unknown): PreviewMode {
  return value === 'native' ? 'native' : 'floating';
}

function sameSettings(left: PageSettings, right: PageSettings): boolean {
  return left.jarPath === right.jarPath
    && left.javaPath === right.javaPath
    && left.previewMode === right.previewMode
    && left.highlightEnabled === right.highlightEnabled
    && left.completionEnabled === right.completionEnabled && left.completionAuto === right.completionAuto;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
