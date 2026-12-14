# PlantUML Local Editor

> Render PlantUML diagrams offline with your own jar: floating preview, syntax highlighting, completion, viewer and PNG/SVG export.
>
> 自带 `plantuml.jar` 的离线渲染：浮窗实时预览、语法高亮与补全、查看器、复制 PNG/SVG。

`Desktop only` · `Obsidian 1.4.0+` · `Works offline` · `Bring your own JAR` · `GPL-3.0`

Write PlantUML in a fenced `plantuml` or `puml` block and let the plugin render it with the `plantuml.jar` on your machine. Source and diagrams stay on your device; the plugin itself makes no network requests.

在 Obsidian 里写 `plantuml` / `puml` 代码块，由本机的 `plantuml.jar` 渲染。源码与图纸不出本机，插件自身不发起网络请求。

[Repository](https://github.com/xingkonghhc/obsidian-local-plantuml-editor) · [Releases](https://github.com/xingkonghhc/obsidian-local-plantuml-editor/releases) · [Issues](https://github.com/xingkonghhc/obsidian-local-plantuml-editor/issues)

Current release is `0.1.2`. 当前版本为 `0.1.2`。

## 为什么选择它 · Why this plugin

This plugin runs the `plantuml.jar` you choose, so the engine stays in your hands. Pin the exact version your diagrams were written against, upgrade on your own schedule, and keep the jar inside your normal audit and backup process. The plugin package stays small, and rendering happens entirely in a local JVM, so source and diagrams never leave the machine.

On top of rendering, it adds the feedback a diagram-heavy vault needs: a floating live preview that updates as you type, eight syntax token classes, context-aware completion, a full-screen viewer with zoom, and error cards that point at the offending line and show the surrounding source.

本插件运行你指定的 `plantuml.jar`，引擎完全由你掌控：可以固定图表所依赖的确切版本，按自己的节奏升级，并把 jar 纳入常规的审计与备份流程。插件包保持轻量，渲染全部在本机 JVM 完成，源码与图纸不出本机。

在渲染之外，它还提供写图时需要的反馈：随输入更新的浮窗实时预览、8 类语法高亮、上下文补全、可缩放的全屏查看器，以及能定位到行并显示附近源码的错误卡片。

## 功能画廊 · Feature gallery

### 1. 边写边看 · Live floating preview

![plantuml 代码块旁显示浮窗渲染图 / a floating preview next to a plantuml block](assets/screens/hero.png)

When the cursor sits inside a `plantuml` block in Live Preview, a floating window shows the diagram beside your source. There is no title bar: the diagram fills the window, and the controls stay out of sight until you need them. Hover the window to fade in a drag strip along the top, a close button in the top-right, and a toolbar at the bottom center with fit, 1:1, reset, copy, the viewer, and the zoom percentage; each new stay also reveals the controls once for a moment. Drag the top strip to move the window, drag the bottom-right corner to resize it, and press the close button or Esc (with the pointer over the window or focus inside it) to hide it for the current stay. Rendering starts 500 ms after you stop typing (300 ms in other contexts), the previous image stays visible until the new one arrives, and the diagram is fitted to the window when it opens.

在实时预览（Live Preview）中把光标放进 `plantuml` 代码块，浮窗会在旁边显示当前源码对应的图。浮窗没有标题栏：图占满整个窗口，控件平时隐去。鼠标移入浮窗后，顶部拖动条、右上角关闭按钮与底部居中的工具栏淡入；工具栏包含「适应窗口」「1:1」「重置」、复制、查看器与缩放百分比，每次重新停留时还会短暂显示一次控件。拖住顶部拖动条可移动浮窗，拖动右下角可调整大小；指针在窗内或焦点在浮窗上时按 Esc，或点右上角，可关闭本次停留的浮窗。停止输入 500ms 后开始渲染（其他场景 300ms），新结果返回前保留上一版图；打开时默认适应窗口。

### 2. 语法高亮 · Syntax highlighting

![八类 token 的语法高亮 / syntax highlighting for eight token classes](assets/screens/highlight.svg)

Inside `plantuml` and `puml` fences, eight token classes are colored: keywords, preprocessor directives, types, arrows, strings, comments, numbers and colors, and stereotypes. Colors come from CSS variables, so a snippet can override any of them without editing the plugin.

`plantuml` / `puml` 围栏内的 8 类 token 会着色：关键字、预处理指令、类型、箭头、字符串、注释、数字与颜色、构造型。配色由 CSS 变量控制，用一段 CSS 片段即可覆盖，无需改插件。

### 3. 上下文补全 · Context-aware completion

![箭头后弹出补全列表 / completion list after an arrow](assets/screens/completion.svg)

Completion appears only inside `plantuml` / `puml` fences: the fence lines themselves, other code blocks, and the text around them never show candidates. On a content line it suggests keywords, types and common snippets, `skinparam` parameter names after `skinparam `, preprocessor directives after `!`, and aliases declared with `as` in the current block. Candidates are ordered by diagram type. By default they appear as you type and can also be summoned with Ctrl+Space; set the trigger to Ctrl+Space only for a quieter editor. While the list is open, Tab accepts the highlighted candidate and Enter never does: Enter closes the list and inserts a newline, so the key keeps its usual "start a new line" meaning. Arrow keys and Page Up / Page Down move the selection. With no list open, Tab keeps its normal indent and snippet-placeholder behavior.

Auto-popup also stops at the diagram body: it fires only inside a fenced block that has a closing fence and only while the cursor has not moved past the last `@end...` line. Past `@enduml`, and in a block whose fence is never closed, typing does not open the list; Ctrl+Space still does.

补全只在 `plantuml` / `puml` 代码块内出现：开闭围栏行、其他语言的代码块以及代码块之外的正文都不会弹出候选。在内容行补关键字、类型与常用片段；`skinparam ` 后补参数名，`!` 后补预处理指令，`as ` 后补当前代码块的别名。候选按图类型排序，默认随输入自动弹出，也可按 Ctrl+Space 手动触发；把触发方式改为「仅 Ctrl+Space」后，只在按键时出现候选。列表打开时，Tab 接受高亮候选，Enter 不接受：Enter 只关闭列表并插入换行，始终保留「另起一行」的含义；方向键与 Page Up / Page Down 移动选中项。列表未打开时，Tab 仍是默认缩进与片段占位符跳转。

自动弹出还以图体为界：只在围栏已闭合、且光标尚未越过最后一个 `@end...` 行时生效。越过 `@enduml` 之后、以及围栏一直未闭合的代码块，输入时不再自动弹出；Ctrl+Space 手动触发仍然可用。

#### 类图成员行 · Class member lines

A class member line starts with a visibility marker (`+`, `-`, `#`, `~`). Typing on such a line does not open the popup, so `+name` no longer collides with keywords such as `namespace`; press Ctrl+Space when you do want candidates there. Enter on a member line only starts a new line with the same leading whitespace — no list marker, no extra indentation; press Ctrl+Space to open the list, then press Tab or click to accept the candidate you want. This indentation is always on and has no setting.

类图成员行以可见性修饰符（`+`、`-`、`#`、`~`）开头。在这类行上输入不会自动弹出候选，因此 `+name` 不会误撞 `namespace` 等关键字；需要候选时按 Ctrl+Space。成员行按回车只另起一行并沿用该行的前导缩进：不插入列表标记、不多缩进；确实要用候选时按 Ctrl+Space 打开列表，再用 Tab 接受或点选。该缩进行为始终启用，没有设置项。

### 4. 查看器 · Full-screen viewer

![覆盖式查看器与缩放工具栏 / overlay viewer with zoom toolbar](assets/screens/viewer.svg)

Double-click a rendered diagram to open the viewer. Drag to pan, use Ctrl+wheel (Cmd on macOS) to zoom between 10% and 800%, and use Fit, 1:1, or Reset; press Esc to close.

双击渲染图打开查看器。按住拖动平移，Ctrl+滚轮（macOS 也可用 Cmd）在 10%–800% 之间缩放；用「适应窗口」「1:1」「重置」调整视图，Esc 关闭。

### 5. 复制 PNG / SVG · Copy as PNG or SVG

![右键菜单中的复制项 / copy actions in the context menu](assets/screens/copy.svg)

Right-click a diagram and copy it to the system clipboard as PNG or SVG, ready to paste into documents, chat, or design tools. PNG is capped at 8192 px on its longest edge; SVG keeps the vector data intact.

在图上右键，可把当前图以 PNG 或 SVG 写入系统剪贴板，直接粘贴到文档、聊天工具或设计软件。PNG 最长边限制在 8192 像素以内，SVG 保留矢量数据。

### 6. 可读的语法错误 · Readable syntax errors

![错误卡显示行号与源码面板 / error card with line number and source panel](assets/screens/error.svg)

A failed render becomes an error card with the line number, the reason, and the source panel; in Live Preview, the editor also underlines the offending line. PlantUML noise such as the welcome banner, license text, and version output is filtered out.

渲染失败时显示错误卡，包含行号、原因与源码面板，编辑器同时给出错行加红色波浪线。Welcome、license、版本号等无关输出会被过滤，只留下可操作的信息。

### 7. 设置页 · Settings

![插件设置页 / plugin settings page](assets/screens/settings.svg)

Pick the jar with a file dialog or paste its path, point to a Java binary only if Obsidian cannot find one, and run the environment check to confirm both. Preview mode, inline image alignment, the syntax highlighting and completion switches, the completion trigger mode, and the diagnostics controls all apply immediately and save automatically. The 帮助与反馈 group at the end opens the issue page and copies diagnostic information.

用文件选择器选中 jar，或直接粘贴路径；Obsidian 找不到 Java 时再填写 Java 可执行文件路径，并用「检测环境」确认两者可用。预览模式、内联图对齐、语法高亮与代码补全两个开关、补全触发方式以及诊断日志设置都即时生效、自动保存。页面末尾的「帮助与反馈」分组可提交问题或复制诊断信息。

## 编辑与渲染时机 · When rendering runs

Rendering follows the cursor, not every key press in the note:

- **First open, once per block.** The first time a block appears in a session it renders once. Scrolling, relayout, or opening the same note again in that session reuses the result instead of rendering again.
- **Edits outside the block are silent.** Typing elsewhere in the note never re-renders the diagram and never switches it to "not updated"; the image stays as it was.
- **Typing between two diagrams stays silent.** When the source of two blocks has not changed, typing in the text between them re-renders neither block and adds no “not updated” badge, even if Obsidian re-lays out or re-mounts both blocks.
- **Edits inside the block.** Changing the block source while the cursor is inside renders after 500 ms of idle time (300 ms in native mode) and keeps the previous image visible meanwhile.
- **Leaving the block** keeps the last image; if the source changed while you were inside, one final render updates it.
- **Alignment changes don't re-render.** Switching between left, center, and right in Settings only moves the inline image; it reuses the rendered result, so no JVM render or block refresh is triggered.
- **PDF export** prefers the already-rendered result — from memory, and from disk when the export runs in a separate window — so a diagram you have already seen prints as an image. A block that has never been rendered on this machine may need to be viewed once first; export never waits for the JVM.

渲染跟随光标，而不是笔记里的每一次按键：

- **首次打开，每块一次。** 一个代码块在会话中第一次出现时渲染一次；之后滚动、重排或重新打开同一篇笔记都复用已有结果，不重复渲染。
- **块外编辑不打扰。** 在笔记其他地方输入不会触发重渲染，也不会把图变成「未更新」；图保持原样。
- **两块之间输入不重渲染。** 在两个代码块之间输入时，只要两个块的源码没变，就不会重新渲染，也不会出现「未更新」角标；Obsidian 重排或重挂载这两个块时同样复用原图。
- **块内编辑。** 光标在块内修改源码时，停止输入 500ms 后渲染（原生模式 300ms），期间继续显示上一版图。
- **光标离开块**保留当前图；如果块内源码有改动，离开时补一次最终渲染。
- **调整对齐不重渲染。** 在设置中切换靠左、居中或靠右只移动内联图的位置，复用已渲染的结果，不会重新请求 JVM，也不刷新代码块。
- **PDF 导出**优先复用已渲染的结果（内存缓存；导出在独立窗口进行时用磁盘缓存），已看过的图会直接以图片印出。从未在本机渲染过的块可能需要先查看一次；导出不会等待 JVM。

## 输入法、诊断与排查 · IME, diagnostics, and troubleshooting

### 输入法组合期间 · While an IME is composing

While an IME candidate window is open, the plugin pauses rendering and completion: it starts no new JVM render, refreshes neither the inline nor the floating diagram, does not rebuild a block's DOM, opens no completion list, and does not let member-line indentation consume Enter. When composition ends it resumes once, in a fixed order (mount, refresh the visible diagram, sync the editor), so a burst of typing costs at most one render per block.

输入法候选框打开期间，插件会暂停渲染与补全：不发起新的 JVM 渲染，不刷新内联图或浮窗，不重建代码块 DOM，不弹出补全列表，Enter 也不会被成员行缩进消费。组合结束后按「挂载 → 刷新可见图 → 同步编辑器」的顺序补做一次，因此一段连续输入对每个代码块最多只产生一次渲染。

### 诊断日志 · Diagnostics log

Diagnostics are on by default. The plugin writes one JSON object per line (JSONL) for key IME, completion, and render events — block remounts, deferred work, flushes, accepted completions — to `<vault>/.obsidian/plugins/plantuml-local-editor/logs/ime.log`, and rotates the file at 2 MB while keeping `ime.log`, `ime.1.log`, and `ime.2.log`. Open or clear it from Settings → PlantUML Local Editor → 诊断, or with the 打开诊断日志 / 清空诊断日志 commands.

Logs stay on your device and are never uploaded. They hold hashes, counts, booleans, enums, and timings; they do not contain note text, absolute paths, or jar and Java paths. The 「记录详细字段」 toggle (off by default) adds per-decision detail — composition start/end, completion probes and results, render scheduling and skips — including completion candidate labels, but still no note text.

诊断日志默认开启，把关键 IME、补全与渲染事件（块重挂载、延迟动作、flush、已接受的补全）写成 JSONL，每行一个事件，路径为 `<vault>/.obsidian/plugins/plantuml-local-editor/logs/ime.log`。单文件达到 2MB 时轮转，保留 `ime.log`、`ime.1.log`、`ime.2.log` 三份；可在「设置 → PlantUML Local Editor → 诊断」中打开或清空，也可使用命令「打开诊断日志」「清空诊断日志」。

日志只留在本机、不会上传：内容为哈希、计数、布尔值、枚举与耗时，不含笔记正文、绝对路径、jar 或 Java 路径。默认关闭的「记录详细字段」会补充组合起止、补全探测与结果、渲染调度与跳过等细节（含补全候选标签），但仍不含笔记正文。

### 排查候选丢失 · Troubleshooting a lost candidate

1. In 诊断, turn on 「记录详细字段」 and make sure 「启用诊断日志」 is on.
2. Reproduce: put the cursor between two diagrams, open a Chinese IME, and keep typing until the candidate window would previously disappear.
3. Open the log from the settings page or run 打开诊断日志, or copy the file from the path above; include `ime.1.log` / `ime.2.log` when present.
4. Read the JSONL file directly: one event per line. A `render:schedule` between `ime:start` and `ime:end`, or an `ime:start` without a matching `ime:end`, points at input the guard did not catch.
5. Turn 「记录详细字段」 back off when you are done; detailed logging writes more and rotates sooner.

中文步骤：

1. 在「诊断」中打开「记录详细字段」，并确认「启用诊断日志」处于开启状态。
2. 复现：把光标放在两个图之间的正文，打开中文输入法持续输入，直到候选框出现丢失。
3. 在设置页点「打开日志」或运行命令「打开诊断日志」，也可以直接复制上面的日志文件；存在 `ime.1.log` / `ime.2.log` 时一并提供。
4. 直接查看 JSONL 文件即可，每行一个事件。若 `ime:start` 与 `ime:end` 之间出现 `render:schedule`，或 `ime:start` 没有配对的 `ime:end`，说明这次输入没有被守卫拦住。
5. 排查结束后关闭「记录详细字段」；详细日志写入更多、轮转更快。

## 快速上手 · Quick start

Three steps: install the plugin, point it at a jar and Java, then write a fenced block. The plugin's settings labels are Chinese; commands and paths are language-neutral.

三步走：安装插件、指定 jar 与 Java、写一个代码块。插件的设置项文案为中文，命令与路径不受界面语言影响。

### 1. 安装 · Install

The community directory page is live: https://community.obsidian.md/plugins/plantuml-local-editor. Use **Add to Obsidian** to install. The in-app Browse list may lag behind the directory due to client caching; restart Obsidian or try again later. You can also install with BRAT from a release, or build from source. The repository is `xingkonghhc/obsidian-local-plantuml-editor`.

社区目录页面已上线：https://community.obsidian.md/plugins/plantuml-local-editor。可在网页点「Add to Obsidian」安装。Obsidian 内的「浏览」列表可能因客户端缓存稍晚出现，重启 Obsidian 或稍后再试。也可以继续使用 BRAT（需先有 Release）或源码安装。

- **社区插件市场 / Community plugins**：社区目录页面已上线，可在网页点「Add to Obsidian」安装。若「设置 → 第三方插件 → 浏览」暂时搜不到，请重启 Obsidian 或稍后再试；也可以使用下面两种方式。
- **BRAT**：在 BRAT 中添加仓库 `xingkonghhc/obsidian-local-plantuml-editor`，安装并启用插件。
- **源码安装 / From source**：clone the repository, install dependencies, then let the install script build and copy the three files into your vault.

  ```bash
  git clone https://github.com/xingkonghhc/obsidian-local-plantuml-editor.git
  cd obsidian-local-plantuml-editor
  npm install
  npm run install:vault -- --vault "/path/to/vault"
  ```

  The script runs `npm run build` inside the plugin package, then copies `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/plantuml-local-editor/`. Paths that contain spaces or Chinese characters work as-is; keep them inside quotes. Point `--config-dir` at a different config folder when you do not use `.obsidian`:

  ```bash
  npm run install:vault -- --vault "/path/to/vault" --config-dir ".obsidian"
  OBSIDIAN_VAULT="/path/to/vault" npm run install:vault
  ```

  ```powershell
  npm run install:vault -- --vault "C:\path\to\vault"
  ```

  `install:vault` is an explicit script: `npm install` and `npm ci` never run it, so a dependency install cannot write into a vault on its own.

  脚本会先在插件包内构建，再把 `main.js`、`manifest.json`、`styles.css` 复制到 `<vault>/.obsidian/plugins/plantuml-local-editor/`。路径含空格或中文时无需额外处理，用引号包住参数即可；配置目录不是 `.obsidian` 时加 `--config-dir`，也可以把 Vault 路径放进 `OBSIDIAN_VAULT`。Windows PowerShell 使用同一命令，脚本会自动选择 `npm.cmd`。`install:vault` 只在显式执行时运行，`npm install` 与 `npm ci` 不会触发安装，也不会写入 Vault。

  To check the build before installing, run `npm run verify`. It rebuilds, then checks the manifest fields, version consistency with `package.json`, the GPL-3.0 license, the three build artifacts, and the `main.js` syntax, exiting non-zero on any failure.

  安装前想先确认构建结果时可运行 `npm run verify`：它会重新构建并检查清单字段、与 `package.json` 的版本一致性、GPL-3.0 许可、三件产物以及 `main.js` 语法，任一项不通过即以非 0 退出。

  **手动复制（备选）· Manual copy (fallback)**：build first, then copy the same three files. 先 `npm run build`，再手动复制三件产物。

  ```bash
  npm run build
  mkdir -p "/path/to/vault/.obsidian/plugins/plantuml-local-editor"
  cp main.js manifest.json styles.css "/path/to/vault/.obsidian/plugins/plantuml-local-editor/"
  ```

  ```powershell
  npm run build
  New-Item -ItemType Directory -Force "C:\path\to\vault\.obsidian\plugins\plantuml-local-editor" | Out-Null
  Copy-Item main.js, manifest.json, styles.css "C:\path\to\vault\.obsidian\plugins\plantuml-local-editor\"
  ```

  三件产物都生成在仓库根目录；`npm run build` 负责输出 `main.js`，`manifest.json` 与 `styles.css` 直接取用。

启用插件后，如果 Obsidian 已经在运行，按 `Ctrl/Cmd + R` 重新加载。

### 2. 配置 jar 与 Java · Configure jar and Java

Open Settings → PlantUML Local Editor, choose the jar, leave the Java field empty if `java` is on your PATH, then run Detect environment.

打开「设置 → PlantUML Local Editor」：

1. **PlantUML jar 路径**：点击「选择文件」选中 `plantuml.jar`，或粘贴完整路径。
2. **Java 可执行文件路径**：留空则使用系统 `PATH` 中的 `java`；找不到 Java 时填写完整路径。
3. 点击「检测环境」，确认 Java 版本与 jar 可用。

需要 Java JRE 11 或更高版本（推荐 17），以及支持 `-pipe -tsvg` 的较新 jar。两者都不随插件分发：

- PlantUML jar：<https://plantuml.com/download>
- Java：<https://adoptium.net/>（Temurin 17）

### 3. 写第一个图 · Write your first diagram

Add a fenced block to any note; `puml` works the same as `plantuml`, and the `@startuml` / `@enduml` wrapper is optional.

在笔记中插入代码块：

````markdown
```plantuml
@startuml
Alice -> Bob: Hello
Bob --> Alice: Hi
@enduml
```
````

`puml` 与 `plantuml` 完全等价；`@startuml` / `@enduml` 可以省略，插件会自动补全。

## 设置项 · Settings

| 设置 / Setting | 默认 / Default | 说明 / Notes |
| --- | --- | --- |
| PlantUML jar 路径 / Jar path | 空 / empty | `plantuml.jar` 的完整路径；可含空格与中文，不需要引号。插件不下载 jar。 |
| Java 可执行文件路径 / Java path | 空 / empty（使用 `PATH`） | 留空时调用系统 `java`；macOS 从 Dock 启动时 `PATH` 可能不含 JDK，建议填完整路径。 |
| 预览模式 / Preview mode | 浮窗 / floating | 浮窗模式边写边看；原生模式在光标离开代码块后于内联位置出图。 |
| 内联图对齐 / Inline image alignment | 靠左 / left | 阅读视图与实时预览中内联图的水平位置：「靠左」「居中」「靠右」。只影响内联图，浮窗与查看器不受影响。 |
| 语法高亮 / Syntax highlighting | 开 / on | 为围栏内的 8 类 token 着色；关闭后立即移除全部装饰，已打开的编辑器无需重开。 |
| 代码补全 / Completion | 开 / on | 提示关键字、类型、片段、别名与 `skinparam` 参数；列表打开时 Tab 接受候选、Enter 换行；关闭后不提供候选，Ctrl+Space 也不可用。 |
| 补全触发方式 / Completion trigger | 自动弹出 + Ctrl+Space / Auto + Ctrl+Space | 补全开启时生效：「自动弹出 + Ctrl+Space」随输入弹出候选，也可按 Ctrl+Space；「仅 Ctrl+Space」只在按键时弹出。关闭补全时保留当前选择，但下拉不可操作。 |
| 启用诊断日志 / Diagnostics | 开 / on | 把关键 IME、补全与渲染事件写入 `logs/ime.log`（JSONL）；关闭后不再写文件。 |
| 记录详细字段 / Detailed log fields | 关 / off | 写入更细的调试字段（含补全候选标签）；仍不记录笔记正文、绝对路径与 jar/Java 路径。 |
| 日志文件 / Log file | — | 显示当前路径，并提供「打开日志」「清空日志」；也可使用命令「打开诊断日志」「清空诊断日志」。 |

Syntax highlighting and completion are two independent switches. Changes save automatically and take effect in open editors immediately; the trigger mode is a sub-option of completion, not a third switch. Member-line indentation is not a switch either — it is always on. Diagnostics settings also save automatically; the detail toggle changes only what is written to the log, not how diagrams render. Inline image alignment (left by default) also applies immediately and reuses the rendered result, so changing it never triggers a new render.

语法高亮与代码补全是两个独立开关，修改后自动保存并立即作用于已打开的编辑器。补全触发方式是代码补全的子选项，不是第三个功能开关。成员行回车缩进同样不是开关，始终启用。诊断日志设置同样自动保存；「记录详细字段」只改变日志内容，不影响渲染。内联图对齐（默认靠左）同样即时生效、无需重新渲染，只调整阅读视图与实时预览中的内联图位置。

## 反馈问题 · Reporting a problem

Bugs and feature requests go to [GitHub Issues](https://github.com/xingkonghhc/obsidian-local-plantuml-editor/issues). In Obsidian, open Settings → PlantUML Local Editor → 帮助与反馈 and choose 提交问题, or run the 反馈问题 command; both open a blank new-issue page. The plugin pre-fills nothing and uploads nothing.

For rendering, completion, or IME problems, include the diagnostic information: choose 复制诊断信息 in the same group, or run the command of the same name. The copied Markdown summary lists the plugin version, Obsidian version, platform, preview mode, inline alignment, highlighting and completion state, diagnostics state, and the log path. It never contains the jar/Java path or note text.

Attach the diagnostic log when the problem involves rendering or completion. It lives at `<vault>/.obsidian/plugins/plantuml-local-editor/logs/ime.log`, with `ime.1.log` and `ime.2.log` as rotated copies. Logs stay on your device unless you attach them; they hold hashes, counts, booleans, enums, and timings, not note text. Turn on 记录详细字段 before reproducing, and turn it off afterwards.

发现缺陷或想提功能建议时，请到 [GitHub Issues](https://github.com/xingkonghhc/obsidian-local-plantuml-editor/issues)。在 Obsidian 中打开「设置 → PlantUML Local Editor → 帮助与反馈」，点「提交问题」，或运行命令「反馈问题」；两者都只打开空白的新建 Issue 页面，不预填、也不上传任何本地信息。

渲染、补全或输入法相关的问题，请附上诊断信息：在同一分组点「复制诊断信息」，或运行同名命令。复制出的 Markdown 摘要包含插件版本、Obsidian 版本、平台、预览模式、内联图对齐、高亮与补全状态、诊断日志状态与日志路径，不含 jar/Java 路径，也不含笔记正文。

问题涉及渲染或补全时，请一并附上诊断日志。路径为 `<vault>/.obsidian/plugins/plantuml-local-editor/logs/ime.log`，轮转出的 `ime.1.log`、`ime.2.log` 一并提供。日志只留在本机，除非你主动附上；内容为哈希、计数、布尔值、枚举与耗时，不含笔记正文。复现前打开「记录详细字段」，结束后再关闭。

## 本地进程、剪贴板与隐私 · Local process, clipboard, and privacy

The plugin never bundles or downloads `plantuml.jar` or Java. To render, it starts a `java` process on your machine (`java -jar <your jar> -pipe -tsvg`) and reuses it between renders; the process ends when Obsidian unloads the plugin. The plugin itself sends nothing over the network.

Clipboard writes happen only when you choose 复制为 PNG or 复制为 SVG; the plugin writes to the system clipboard and never reads it. Copy as PNG prefers the async Clipboard API and falls back to a hidden textarea plus `document.execCommand('copy')` where that API is unavailable.

Diagnostics are written to `<vault>/.obsidian/plugins/plantuml-local-editor/logs/ime.log` as JSONL and stay on your device. 提交问题 opens a blank GitHub issue page and uploads nothing. The PDF cache under the plugin folder holds rendered SVG for export and contains no note text.

All styling ships in the single `styles.css` in the plugin root: Obsidian loads only that file from the plugin folder, so styles are not split into per-feature CSS files.

本插件不内置、不下载 `plantuml.jar` 与 Java。渲染时在本机启动 `java` 进程（`java -jar <你的 jar> -pipe -tsvg`），并在多次渲染之间复用；Obsidian 卸载插件时结束该进程。插件自身不向网络发送任何内容。

只有在你选择「复制为 PNG」「复制为 SVG」时才会写入系统剪贴板，插件不读取剪贴板内容。复制为 PNG 优先使用异步 Clipboard API；该 API 不可用时回退到隐藏 textarea 加 `document.execCommand('copy')`。

诊断日志以 JSONL 写入 `<vault>/.obsidian/plugins/plantuml-local-editor/logs/ime.log`，只留在本机。「提交问题」只打开空白 GitHub Issue 页面，不上传任何信息。插件目录下的 PDF 缓存保存已渲染的 SVG 供导出复用，不含笔记正文。

全部样式集中在插件根目录的单个 `styles.css`：Obsidian 只从插件目录加载这一个样式文件，因此不按功能拆分为多个 CSS 文件。

## 兼容性与限制 · Compatibility and limits

The plugin is desktop-only and depends on Java; the list below covers the boundaries worth knowing before you rely on it.

插件仅支持桌面端，并依赖 Java。以下边界建议在长期使用前确认。

- **仅桌面端 / Desktop only**：仅支持 Obsidian 桌面版 1.4.0 或更高（`manifest.json` 的 `minAppVersion` 为 1.4.0），不支持移动端。
- **需要 Java / Java required**：插件不内置、不下载 Java 与 jar；缺少其一时不会渲染。
- **阅读视图不增强 / Reading view**：阅读视图渲染的是 SVG，没有语法高亮与代码补全。
- **块外改动需进块更新 / External edits**：在其他窗口或 Obsidian 之外改写块源码后，图保持旧版本，光标移入该块或重新打开笔记时才更新。
- **单块单图 / One diagram per block**：一个代码块只渲染第一张图；多个 `@startuml ... @enduml` 请拆到不同代码块。
- **别名不跨文件 / Aliases stay local**：补全只索引当前代码块内 `Name as Alias` 的别名，不跨代码块、不跨文件。
- **`skinparam` 只补参数名 / Parameters only**：不补取值，取值请按 PlantUML 文档手写。
- **不做语法校验 / No validation**：缺少 `end`、未知关键字等由 jar 的渲染结果报错，插件不提前标记。
- **复制只进剪贴板 / Clipboard only**：不导出文件；PNG 最长边 8192 像素，超大图按比例缩小。
- **会话内记忆 / Session-only layout**：浮窗的位置与尺寸只在当前 Obsidian 会话内保留，重启后回到默认值。
- **诊断日志本地留存 / Diagnostics stay local**：默认开启、只写入插件目录下的 JSONL，不上传；可在设置页或命令中清空。
- **远程引用例外 / Remote references**：插件不发网络请求，但源码中的 `!include https://...` 或远程图片仍可能由 PlantUML 或浏览器访问。

### 常见错误 · Common errors

Run the jar once from a terminal to confirm the basics:

```bash
java -version
java -jar /path/to/plantuml.jar -version
```

```powershell
java -version
java -jar C:\path\to\plantuml.jar -version
```

| 错误标题 / Error | 处理 / Fix |
| --- | --- |
| 未配置 PlantUML jar | 在设置页选择或粘贴正确的 `plantuml.jar` 路径。 |
| 找不到 Java 运行时 | 安装 JRE 11+（推荐 17），或填写 java 可执行文件的完整路径。 |
| Java 无法执行 | macOS/Linux 执行 `chmod +x`，或改填其他 java 路径。 |
| PlantUML 语法错误 | 按提示检查行号、`@startuml` / `@enduml` 与语法。 |
| 渲染超时 | 单帧超过 5 秒即超时并重启进程；拆分大图或稍后重试。 |
| 渲染服务不可用 | 渲染进程连续异常退出；检查 jar/java，保存设置或重启 Obsidian。 |
| 无法解析渲染输出 | 通常是 jar 版本不兼容；升级到支持 `-pipe -tsvg` 的较新 jar。 |
| 复制失败 | 提示无法生成 PNG 时改用「复制为 SVG」；提示剪贴板失败时检查系统权限。 |

## FAQ

### 为什么不内置 plantuml.jar？ · Why not bundle the jar?

The jar is large, updates often, and some teams must run a specific version. Keeping it outside the plugin makes the plugin package smaller, lets you upgrade PlantUML without waiting for a plugin release, and keeps the audit surface clear.

jar 体积较大、更新频繁，而且不同团队可能被要求使用特定版本。让 jar 留在插件之外，插件包更小，升级引擎不需要等插件发版，审计范围也更清楚。

### 能完全离线使用吗？ · Does it work fully offline?

Yes. The plugin makes no network requests; rendering runs in a local `java` process. The exception is source that explicitly references remote resources, such as `!include https://...` or remote images, which PlantUML or the browser may still fetch.

能。插件自身不发起网络请求，渲染由本机 `java` 进程完成。唯一的例外是源码显式引用远程资源（例如 `!include https://...` 或远程图片），这类地址可能由 PlantUML 或浏览器主动访问，涉密场景请避免。

### 应该使用哪个 jar 版本？ · Which jar version should I use?

Use a recent official `plantuml.jar` that supports `-pipe -tsvg`. Very old jars or repackaged jars with `-pipe` removed can produce output the plugin cannot parse.

使用官方较新的 `plantuml.jar`，需支持 `-pipe -tsvg`。过旧或被裁剪过 `-pipe` 支持的 jar 可能导致输出无法解析。

### 为什么编辑时内联位置没有图？ · Why is there no diagram where the block sits while editing?

In Live Preview, a code block shows editable source while the cursor is inside it, so Obsidian does not render the inline image. Floating preview fills that gap; switch to native mode if you prefer the inline image after the cursor leaves the block.

实时预览中，光标位于代码块内时 Obsidian 显示可编辑源码，内联位置不出图。浮窗模式用于补足这一段；若更希望光标离开后再看内联图，可切换到原生模式。

## 许可证 · License

GNU General Public License v3.0 (GPL-3.0-only). See [LICENSE](LICENSE).

GNU 通用公共许可证第 3 版（GPL-3.0-only）。见 [LICENSE](LICENSE)。
