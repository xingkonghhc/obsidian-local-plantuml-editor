/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-14
 * @responsibility 渲染设置页「帮助与反馈」分组：问题入口、复制诊断信息与排障说明。
 */

import { Setting } from 'obsidian';
import { ISSUES_URL, REPO_URL } from './feedback';
import { createFeedbackActions } from './host';
import type { FeedbackContext } from './host';

/**
 * 在设置页末尾追加「帮助与反馈」分组。
 * 单独成文件是为了让设置页主体保持精简，命令面板复用同一套 FeedbackActions。
 */
export function renderFeedbackSection(containerEl: HTMLElement, context: FeedbackContext): void {
  new Setting(containerEl).setName('帮助与反馈').setHeading();

  const actions = createFeedbackActions(context);
  new Setting(containerEl)
    .setName('遇到问题？')
    .setDesc('涉及渲染或补全的问题，请附上诊断信息与诊断日志；日志不记录笔记正文。')
    .addButton((button) => {
      button.setButtonText('提交问题').setCta().onClick(() => {
        void actions.openIssue();
      });
    })
    .addButton((button) => {
      button.setButtonText('复制诊断信息').onClick(() => {
        void actions.copyDiagnostics();
      });
    });

  containerEl.createEl('p', {
    cls: 'setting-item-description',
    text: `问题页面：${ISSUES_URL} · 项目主页：${REPO_URL}`,
  });
}
