/**
 * Copyright (c) 2026 xingkonghhc
 * SPDX-License-Identifier: GPL-3.0-only
 * @author xingkonghhc
 * @created 2026-12-12
 * @responsibility 以运行时样式注入 PlantUML 高亮配色变量与类名，作为根目录 styles.css 的兜底。
 */

// 样式注入是全局副作用，只允许由 feature.setup 调用一次；卸载动作交给 registry 统一登记。

/** 避免重复注入；插件卸载时移除 */
export const HIGHLIGHT_STYLE_ID = 'plantuml-local-editor-highlight-styles';

/** 明暗两套配色与 token 类名；与 styles.css 中约定保持一致 */
const HIGHLIGHT_STYLE = `
:root,
.theme-light {
  --puml-keyword: #6f42c1;
  --puml-directive: #b45309;
  --puml-type: #0e7490;
  --puml-arrow: #be123c;
  --puml-string: #15803d;
  --puml-comment: #64748b;
  --puml-number: #a21caf;
  --puml-stereotype: #475569;
}
.theme-dark {
  --puml-keyword: #c4b5fd;
  --puml-directive: #fcd34d;
  --puml-type: #67e8f9;
  --puml-arrow: #fda4af;
  --puml-string: #86efac;
  --puml-comment: #94a3b8;
  --puml-number: #f0abfc;
  --puml-stereotype: #cbd5e1;
}
.plantuml-hl-keyword { color: var(--puml-keyword); }
.plantuml-hl-directive { color: var(--puml-directive); }
.plantuml-hl-type { color: var(--puml-type); }
.plantuml-hl-arrow { color: var(--puml-arrow); }
.plantuml-hl-string { color: var(--puml-string); }
.plantuml-hl-comment { color: var(--puml-comment); font-style: italic; }
.plantuml-hl-number { color: var(--puml-number); }
.plantuml-hl-stereotype { color: var(--puml-stereotype); }
.plantuml-hl-directive,
.plantuml-hl-arrow { font-weight: 700; }
`;

/**
 * 注入高亮样式；非 DOM 环境或已注入时静默跳过。
 * 生产环境优先使用 styles.css；此兜底保证当前版本在没有根样式文件改动时也能正确着色。
 *
 * @param addDisposable 可选清理登记；重复注入被跳过时不会登记新的清理动作
 */
export function installHighlightStyles(addDisposable?: (dispose: () => void) => void): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(HIGHLIGHT_STYLE_ID)) return;

  const style = document.createElement('style');
  style.id = HIGHLIGHT_STYLE_ID;
  style.textContent = HIGHLIGHT_STYLE;
  document.head.appendChild(style);
  addDisposable?.(() => style.remove());
}
