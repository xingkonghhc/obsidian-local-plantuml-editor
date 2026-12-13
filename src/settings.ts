/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 实现设置页：配置渲染环境、预览、外观、编辑器与诊断，并提供帮助与反馈入口。
 */

import { Notice, Platform, PluginSettingTab, Setting } from 'obsidian';
import type { ButtonComponent, DropdownComponent, Plugin, TextComponent } from 'obsidian';
import { NodeFileProbe } from './render/probe';
import type { FileProbe } from './render/probe';
import { NodeProcessRunner } from './render/process';
import { DEFAULT_SETTINGS } from './types';
import type { PlantumlSettings, PreviewMode, ProcessRunner } from './types';
import { refreshEditorFeatures } from './editor/registry';
import { editorSettingsEqual, normalizeEditorSettings } from './editor/shared/types';
import { pickJarFile } from './settings/picker';
import { detectEnvironment } from './settings/probe';
import { openLogFile } from './settings/diagnostics-log';
import { clear as clearLog, getLogFilePath } from './diagnostics/logger';
import { normalizeDiagnosticsSettings } from './diagnostics/settings';
import { normalizeInlineAlign, normalizeInlineAppearance } from './appearance/inline-align';
import {
  formatSize,
  renderDiagnostics,
  renderDiagnosticsBusy,
  renderDiagnosticsFatal,
  renderDiagnosticsIdle,
} from './settings/diagnostics';
import { renderFeedbackSection } from './feedback/settings-section';

export { detectEnvironment } from './settings/probe';
export type {
  DetectEnvironmentOptions,
  EnvironmentProbe,
  JavaProbe,
  JavaProbeState,
  JarProbe,
} from './settings/probe';

/** 设置页依赖；未注入的项使用桌面端默认实现，测试可全部替换 */
export interface SettingsPageDeps {
  /** 进程启动器；「检测环境」用它执行 java/jar 版本探测 */
  processRunner?: ProcessRunner;
  /**
   * 渲染相关设置变更回调。主程序据此重启/重建 renderer，并通知已打开视图切换呈现方式。
   * 仅在路径或预览模式变化时触发；编辑器功能由 registry 重配，不重启渲染进程。
   */
  onSettingsChange?: (next: PlantumlSettings, prev: PlantumlSettings) => void | Promise<void>;
  /** 文件探测；测试注入以避免真实读盘 */
  fileProbe?: FileProbe;
  /** 是否桌面端；默认 Platform.isDesktopApp，移动端不提供文件选择器 */
  isDesktop?: boolean;
  /** 诊断日志开关变化回调；主程序据此重配日志单例 */
  onDiagnosticsChange?: (next: PlantumlSettings, prev: PlantumlSettings) => void;
  /** 外观变化回调；主程序据此刷新 body 数据属性，不重建渲染器 */
  onAppearanceChange?: (next: PlantumlSettings, prev: PlantumlSettings) => void;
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
  private completionModeDropdown: DropdownComponent | null = null;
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
    renderDiagnosticsIdle(this.diagnosticsEl, settings.jarPath);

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

    // C. 外观：只影响内联图，切换后即时生效且不触发重新渲染
    new Setting(containerEl).setName('外观').setHeading();

    new Setting(containerEl)
      .setName('内联图对齐')
      .setDesc('控制阅读/预览模式中内联图的水平位置；浮窗与查看器不受影响。')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('left', '靠左')
          .addOption('center', '居中')
          .addOption('right', '靠右')
          .setValue(settings.appearance.inlineAlign)
          .onChange((value) => {
            void this.commit((current) => ({
              appearance: { ...current.appearance, inlineAlign: normalizeInlineAlign(value) },
            }));
          });
      });

    new Setting(containerEl).setName('编辑器').setHeading();
    this.addToggle(
      containerEl,
      '语法高亮',
      '为 plantuml/puml 围栏内的关键字、类型、箭头等着色；关闭后移除全部装饰。',
      settings.editor.highlight.enabled,
      (value) => {
        void this.commit((current) => ({
          editor: { ...current.editor, highlight: { enabled: value } },
        }));
      },
    );
    this.addToggle(
      containerEl,
      '代码补全',
      '在 plantuml/puml 围栏内提示关键字、片段、别名与 skinparam 参数；关闭后 Ctrl+Space 也不可用。',
      settings.editor.completion.enabled,
      (value) => {
        void this.commit((current) => ({
          editor: { ...current.editor, completion: { ...current.editor.completion, enabled: value } },
        })).then(() => {
          // 下拉不是功能开关：补全关闭时保留当前触发方式，只禁用控件
          this.completionModeDropdown?.setDisabled?.(!value);
        });
      },
    );

    new Setting(containerEl)
      .setName('补全触发方式')
      .setDesc('自动弹出会随输入显示候选；仅 Ctrl+Space 只在显式触发时显示。补全关闭时此项不生效。')
      .addDropdown((dropdown) => {
        this.completionModeDropdown = dropdown;
        dropdown
          .addOption('auto', '自动弹出 + Ctrl+Space')
          .addOption('manual', '仅 Ctrl+Space')
          .setValue(settings.editor.completion.autoPopup ? 'auto' : 'manual')
          .onChange((value) => {
            void this.commit((current) => ({
              editor: {
                ...current.editor,
                completion: { ...current.editor.completion, autoPopup: value === 'auto' },
              },
            }));
          });
        dropdown.setDisabled?.(!settings.editor.completion.enabled);
      });

    // D. 诊断
    new Setting(containerEl).setName('诊断').setHeading();

    this.addToggle(
      containerEl,
      '启用诊断日志',
      '把 IME、补全与渲染事件写入本地 JSONL 日志；默认开启，便于排查候选丢失。',
      settings.diagnostics.enabled,
      (value) => {
        void this.commit((current) => ({
          diagnostics: { ...current.diagnostics, enabled: value },
        }));
      },
    );
    this.addToggle(
      containerEl,
      '记录详细字段',
      '开启后在日志中记录候选标签、事件字段与组合时序；不写入笔记正文。',
      settings.diagnostics.verbose,
      (value) => {
        void this.commit((current) => ({
          diagnostics: { ...current.diagnostics, verbose: value },
        }));
      },
    );

    new Setting(containerEl)
      .setName('日志文件')
      .setDesc(getLogFilePath() || '日志未启用或插件目录不可用。')
      .addButton((button) => {
        button.setButtonText('打开日志').onClick(() => {
          void openLogFile(getLogFilePath());
        });
      })
      .addButton((button) => {
        button.setButtonText('清空日志').onClick(() => {
          clearLog();
          new Notice('诊断日志已清空。');
        });
      });

    // E. 帮助与反馈：摘要只含版本、平台与开关，不含 jar/Java 路径与笔记正文
    renderFeedbackSection(containerEl, {
      manifestVersion: this.plugin.manifest.version,
      getSettings: () => readSettings(this.plugin.settings),
    });

    void this.refreshJarStatus();
  }
  /** 渲染布尔开关；addToggle 在旧版宿主或测试桩中可能缺失，缺失时跳过 */
  private addToggle(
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
   * 路径或预览模式变化时调用 onSettingsChange；编辑器功能变化时只调用 registry 重配。
   * patch 支持 updater，避免闭包持有渲染时的旧快照覆盖刚提交的其它字段。
   */
  private async commit(
    patch: Partial<PlantumlSettings> | ((current: PlantumlSettings) => Partial<PlantumlSettings>),
  ): Promise<void> {
    const previous = readSettings(this.plugin.settings);
    const resolved = typeof patch === 'function' ? patch(previous) : patch;
    const next = normalizeSettings({ ...previous, ...resolved });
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

    // 编辑器功能与渲染进程无关：只重配 Compartment，不影响已渲染块
    if (!editorSettingsEqual(previous.editor, next.editor)) {
      refreshEditorFeatures(this.plugin);
    }

    // 日志开关与渲染进程无关：重配日志单例即可，不重建 renderer。
    if (previous.diagnostics.enabled !== next.diagnostics.enabled
      || previous.diagnostics.verbose !== next.diagnostics.verbose) {
      this.deps.onDiagnosticsChange?.(next, previous);
    }

    // 外观变化只刷新 body 数据属性，不触发重新渲染。
    if (previous.appearance.inlineAlign !== next.appearance.inlineAlign) {
      this.deps.onAppearanceChange?.(next, previous);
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
    renderDiagnosticsBusy(this.diagnosticsEl);

    try {
      const persisted = readSettings(this.plugin.settings);
      const probe = await detectEnvironment(this.processRunner, {
        javaPath: this.javaInput?.getValue() ?? persisted.javaPath,
        jarPath: this.jarInput?.getValue() ?? persisted.jarPath,
        fileProbe: this.fileProbe,
      });
      renderDiagnostics(this.diagnosticsEl, probe);
    } catch (error) {
      // detectEnvironment 设计为不抛；这里是最后的防御，保证界面不崩
      renderDiagnosticsFatal(this.diagnosticsEl, errorMessage(error));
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
}

// ---------------------------------------------------------------------------
// 注册与工具函数
// ---------------------------------------------------------------------------

/**
 * 注册设置页（可注入 ProcessRunner、FileProbe 与变更回调）。
 * 主程序完成依赖装配后应调用本函数；registerSettings 是模块契约的兼容入口。
 */
export function registerSettingsWithDeps(plugin: Plugin, deps: SettingsPageDeps = {}): void {
  // 编辑器功能由 main.ts 通过 registerEditorFeatures 注册，本模块只负责设置读写与重配通知
  plugin.addSettingTab(new LocalPlantumlSettingTab(plugin, deps));
}

/** 模块统一注册入口；可传依赖，未注入时使用桌面端默认实现 */
export function registerSettings(plugin: Plugin, deps: SettingsPageDeps = {}): void {
  registerSettingsWithDeps(plugin, deps);
}

/** 读取插件设置并纠正非法值；旧 flat 键由 normalizeEditorSettings 迁移 */
function readSettings(raw: unknown): PlantumlSettings {
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw
    : {}) as Partial<PlantumlSettings>;
  return normalizeSettings({
    jarPath: typeof source.jarPath === 'string' ? source.jarPath : DEFAULT_SETTINGS.jarPath,
    javaPath: typeof source.javaPath === 'string' ? source.javaPath : DEFAULT_SETTINGS.javaPath,
    previewMode: toPreviewMode(source.previewMode),
    appearance: normalizeInlineAppearance(source.appearance),
    editor: normalizeEditorSettings(raw),
    diagnostics: normalizeDiagnosticsSettings((source as { diagnostics?: unknown }).diagnostics),
  });
}

/** 归一化：去掉路径首尾空白（内部空格/中文保留），枚举值回落到 floating */
function normalizeSettings(settings: PlantumlSettings): PlantumlSettings {
  return {
    jarPath: settings.jarPath.trim(),
    javaPath: settings.javaPath.trim(),
    previewMode: toPreviewMode(settings.previewMode),
    appearance: normalizeInlineAppearance(settings.appearance),
    editor: normalizeEditorSettings(settings),
    diagnostics: normalizeDiagnosticsSettings(settings.diagnostics),
  };
}


function toPreviewMode(value: unknown): PreviewMode {
  return value === 'native' ? 'native' : 'floating';
}

function sameSettings(left: PlantumlSettings, right: PlantumlSettings): boolean {
  return left.jarPath === right.jarPath
    && left.javaPath === right.javaPath
    && left.previewMode === right.previewMode
    && left.appearance.inlineAlign === right.appearance.inlineAlign
    && left.diagnostics.enabled === right.diagnostics.enabled
    && left.diagnostics.verbose === right.diagnostics.verbose
    && editorSettingsEqual(left.editor, right.editor);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
