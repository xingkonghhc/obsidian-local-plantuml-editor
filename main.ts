/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 插件组合根：创建渲染内核与进程依赖，按顺序装配设置页、查看器、浮窗、代码块处理、导出与反馈命令，并在卸载时释放资源。
 */

import path from 'node:path';
import { Notice, Plugin } from 'obsidian';
import { DEFAULT_SETTINGS, type PlantumlSettings, type PreviewMode, type Renderer } from './src/types';
import { createDiskCache } from './src/render/disk-cache';
import { createRenderer } from './src/render/index';
import { NodeProcessRunner } from './src/render/process';
import { NodeFileProbe, systemClock } from './src/render/probe';
import { registerSettings } from './src/settings';
import { refreshAllPlantumlBlocks, registerCodeBlockProcessor } from './src/view/processor';
import { openViewer, registerViewer } from './src/ui/viewer';
import { registerFloating, type FloatingController } from './src/ui/floating';
import { registerExport } from './src/export/clipboard';
import { openDiagramMenu } from './src/export/menu';
import { registerEditorFeatures } from './src/editor/registry';
import { normalizeEditorSettings } from './src/editor/shared/types';
import { disposeComposition } from './src/editor/composition';
import { clear as clearLog, configure as configureLogger, flush as flushLogger, getLogFilePath } from './src/diagnostics/logger';
import { normalizeDiagnosticsSettings } from './src/diagnostics/settings';
import { openLogFile } from './src/settings/diagnostics-log';
import { applyInlineAlign, clearInlineAlign, normalizeInlineAppearance } from './src/appearance/inline-align';
import { createFeedbackActions } from './src/feedback/host';


/** PlantUML Local Editor 插件入口；main.ts 只做装配，不承载业务逻辑 */
export default class PlantumlLocalEditorPlugin extends Plugin {
  /**
   * 当前生效的设置（磁盘数据与默认值合并后的结果）。
   * 组合根自有内存快照，不是宿主 API；保留 public 供诊断与验收读取。
   */
  plantumlSettings: PlantumlSettings = { ...DEFAULT_SETTINGS };

  /** 渲染门面；onload 创建，onunload 释放 */
  private renderer: Renderer | null = null;
  /** 浮窗控制器；设置变化与卸载时都要通知 */
  private floating: FloatingController | null = null;
  /** 预览模式订阅者；设置页只提供 onSettingsChange，这里做一次扇出 */
  private readonly previewModeListeners = new Set<(mode: PreviewMode) => void>();

  override async onload(): Promise<void> {
    await this.loadSettings();
    // 先把内联对齐写到 body，首屏渲染即有正确的左右 margin；变更由设置页回调即时刷新。
    // 这里刻意用主窗口 document：外观属性是插件级状态，不能随 popout 焦点漂移；
    // 该文件对 prefer-active-doc 的豁免见 eslint.config.mjs 的说明。
    applyInlineAlign(document, this.plantumlSettings.appearance.inlineAlign);
    // 诊断日志必须先就绪，后续编辑器功能与渲染路径的日志才有落点。
    this.configureDiagnostics();

    // 1. 进程启动器、时钟与文件探测：生产实现；测试注入替身后无需真实 Java
    const runner = new NodeProcessRunner();
    const probe = new NodeFileProbe();

    // 2. 渲染门面：配置用 getter 读取，设置变更后无需重建对象。
    //    磁盘缓存落在插件目录下，供导出/重挂载路径同步 peek；目录未知时禁用磁盘层。
    const diskCache = createDiskCache({
      dir: this.manifest.dir ? path.join(this.manifest.dir, 'cache') : '',
    });
    const renderer = createRenderer(
      () => ({ jarPath: this.plantumlSettings.jarPath, javaPath: this.plantumlSettings.javaPath }),
      { runner, clock: systemClock, probe, diskCache },
    );
    this.renderer = renderer;

    // 3. 编辑器功能（语法高亮 / 代码补全）：注册一次 Compartment，设置变化时由 settings 触发重配
    registerEditorFeatures(this, () => this.plantumlSettings.editor);

    // 4. 设置页：路径变更后清缓存、重启 JVM，并刷新所有已渲染块与浮窗
    registerSettings(this, {
      processRunner: runner,
      getSettings: () => this.plantumlSettings,
      commitSettings: (next) => this.commitSettings(next),
      onSettingsChange: async (next, prev) => {
        await renderer.reset();
        refreshAllPlantumlBlocks();
        this.floating?.refresh();
        if (next.previewMode !== prev.previewMode) this.emitPreviewMode(next.previewMode);
      },
      onDiagnosticsChange: (next) => {
        this.configureDiagnostics(next);
      },
      // 外观只改 body 数据属性，不重启渲染器、不刷新已渲染块。
      // 设置变更仍写主窗口 body，理由与 onload 相同，避免写到当前聚焦的 popout。
      onAppearanceChange: (next) => {
        applyInlineAlign(document, next.appearance.inlineAlign);
      },
    });

    // 5. 查看器与浮窗：浮窗依赖 getter 读取最新模式，模式订阅由本类扇出
    registerViewer(this);
    const floating = registerFloating(this, {
      getPreviewMode: () => this.plantumlSettings.previewMode,
      onPreviewModeChange: (listener) => this.subscribePreviewMode(listener),
    });
    this.floating = floating;

    // 6. 代码块处理器：注入渲染器、查看器、右键菜单、浮窗与模式读取
    registerCodeBlockProcessor(this, {
      renderer,
      openViewer: (svg, input) => openViewer(svg, input),
      openMenu: (event, svg) => openDiagramMenu(event, svg),
      floating,
      getPreviewMode: () => this.plantumlSettings.previewMode,
    });

    // 7. 导出能力：无常驻资源，只登记装配契约
    registerExport(this);

    // 8. 诊断日志命令：与设置页按钮共用同一套文件打开/清空逻辑
    this.addCommand({
      id: 'open-diagnostics-log',
      name: '打开诊断日志',
      callback: () => {
        void openLogFile(getLogFilePath());
      },
    });
    this.addCommand({
      id: 'clear-diagnostics-log',
      name: '清空诊断日志',
      callback: () => {
        clearLog();
        new Notice('诊断日志已清空。');
      },
    });

    // 9. 问题反馈：命令面板与设置页共用同一套诊断摘要，入口不预填任何本地信息
    const feedback = createFeedbackActions({
      manifestVersion: this.manifest.version,
      getSettings: () => this.plantumlSettings,
    });
    this.addCommand({
      id: 'report-issue',
      name: '反馈问题',
      callback: () => {
        void feedback.openIssue();
      },
    });
    this.addCommand({
      id: 'copy-diagnostic-info',
      name: '复制诊断信息',
      callback: () => {
        void feedback.copyDiagnostics();
      },
    });
  }

  override onunload(): void {
    // 移除 body 上的外观属性，避免插件禁用后仍影响宿主页面的内联图布局；
    // 必须清理 onload 写入的同一个主窗口 body。
    clearInlineAlign(document);
    // 先释放 UI（浮窗持有 DOM、手势与菜单监听），再关闭渲染进程；
    // processor 的防抖定时器与事件监听由 plugin.register 的撤销回调按注册顺序清理。
    disposeComposition();
    flushLogger();
    this.floating?.destroy();
    this.floating = null;
    this.previewModeListeners.clear();

    const renderer = this.renderer;
    this.renderer = null;
    if (renderer) void renderer.dispose();
  }

  /** 按当前设置重配日志单例；目录固定在插件目录下的 logs 子目录 */
  private configureDiagnostics(settings: PlantumlSettings = this.plantumlSettings): void {
    const dir = this.manifest.dir ? path.join(this.manifest.dir, 'logs') : '';
    configureLogger({
      dir,
      enabled: settings.diagnostics.enabled,
      verbose: settings.diagnostics.verbose,
    });
  }

  /** 订阅预览模式变化；返回取消订阅函数（供浮窗注册时持有） */
  private subscribePreviewMode(listener: (mode: PreviewMode) => void): () => void {
    this.previewModeListeners.add(listener);
    return () => {
      this.previewModeListeners.delete(listener);
    };
  }

  /** 广播预览模式；单个订阅者异常不得影响设置保存流程 */
  private emitPreviewMode(mode: PreviewMode): void {
    for (const listener of [...this.previewModeListeners]) {
      try {
        listener(mode);
      } catch {
        // 订阅者自身的 DOM 异常与设置持久化无关，忽略后继续通知其他人
      }
    }
  }

  /**
   * 读取持久化设置并纠正非法值。
   * 显式白名单构造，避免旧 flat 键（highlightEnabled 等）被 Object.assign 带回内存并再次写盘；
   * 旧键由 normalizeEditorSettings 一次性迁移到 editor 嵌套结构。
   */
  async loadSettings(): Promise<void> {
    const stored: unknown = await this.loadData();
    const source = stored && typeof stored === 'object' && !Array.isArray(stored)
      ? stored as Record<string, unknown>
      : {};
    this.plantumlSettings = {
      jarPath: typeof source.jarPath === 'string' ? source.jarPath : DEFAULT_SETTINGS.jarPath,
      javaPath: typeof source.javaPath === 'string' ? source.javaPath : DEFAULT_SETTINGS.javaPath,
      previewMode: source.previewMode === 'native' ? 'native' : 'floating',
      appearance: normalizeInlineAppearance(source.appearance),
      editor: normalizeEditorSettings(stored),
      diagnostics: normalizeDiagnosticsSettings(source.diagnostics),
    };
  }

  /**
   * 唯一的设置写入口：先落盘成功，再更新内存快照。
   * 失败时快照保持调用前的值，由设置页提示用户，组合根不做回滚。
   */
  private async commitSettings(next: PlantumlSettings): Promise<void> {
    await this.saveData(next);
    this.plantumlSettings = next;
  }
}
