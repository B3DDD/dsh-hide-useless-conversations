# 隐藏无用对话 · Hide useless conversations

> **手动或自动地给上下文剪枝——烧了50亿TOKEN之后发自灵魂深处的感触！**
>
> 把无用的对话从上下文里拿出来，把注意力留给主线。

[![npm](https://img.shields.io/npm/v/less-context-buttons.svg)](https://www.npmjs.com/package/less-context-buttons) ![License: MIT](https://img.shields.io/badge/license-MIT-3157f5.svg) ![DSH plugin](https://img.shields.io/badge/DSH-plugin-131722.svg)

![隐藏无用对话封面：手动或自动地给上下文剪枝](assets/cover.png)

一个给 **DeepSeek Harness（DSH）** 的社区插件。它不删除任何日志，只是在每条消息的操作栏里多给两个动作：**折叠**，眼不见为净但仍留在上下文；**隐藏**，同时移出后续模型上下文。再往上，是一块按主题整理、批量折叠分支的管理面板。

> 当前版本 `0.1.2`，面向 DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`），MIT 开源。v0.1.x 已实现**手动**折叠 / 隐藏与主题整理；**自动剪枝**是正在推进的设计目标。
>
> DSH `0.3.x` 用户请继续使用 `0.1.1`；`0.1.2` 起按 0.4 的 Session 与客户端接口重新验证。

## 安装

```sh
# npm（推荐；首个 0.1.2 发布期内显式指定版本）
dsh plugin add less-context-buttons@0.1.2

# 或从 GitHub 安装
dsh plugin add github:B3DDD/less-context-buttons
```

也可以在 **DSH → 插件 → 添加插件** 中填写本仓库地址，或下载 [v0.1.2 Release](https://github.com/B3DDD/less-context-buttons/releases/tag/v0.1.2) 中的预构建 tarball 安装。Desktop 端本地开发版与公开发布版包名不同，请勿同时启用两份。

## 为什么需要它

长对话里，真正留在主线上的内容往往只有一小部分。更多已经解决的小问题——查一条命令、试错一次、对某个细节的临时讨论——仍以完整消息留在聊天流和每一次模型请求里，占着位置、消耗 token，也持续占用你的注意力。

「隐藏无用对话」先提供**手动**的上下文控制，而不是让模型擅自猜哪些该忘：

1. **折叠**：聊天流里收起，后续上下文照常保留。
2. **隐藏**：聊天流和后续模型上下文里都拿走，原始日志完整保留。
3. **按主题批量处理**：AI 先把历史归纳成几个主题选项，你选一个主干，其余成为分支；可以调整归类，再一键折叠或隐藏整条分支。

### 规划：自动剪枝

当前 `0.1.x` 不自动执行隐藏，也不删除任何消息或原始日志。上游原生提案里的下一步设计目标：

- 上游原生集成提案与讨论：[deepseek-harness#16464](https://github.com/deepseek-ai/deepseek-harness/discussions/16464)
- 在 turn 结束、主线切换、上下文占用接近阈值或执行 `/prune` 时，识别已完成的旁支。
- 默认只给建议（「将折叠 / 隐藏 N 段，预计节省 X token」），用户一键确认。
- 可选自动模式先从**自动折叠旧分支**开始；自动隐藏需显式开启、达到置信门槛、记录原因，并保证 pin / 手动恢复永远覆盖自动决策。
- 当前主干、最近 N 轮、未解决问题与运行中的工具链始终受保护。

## 视觉方案：工具栏就是产品

这个插件不从侧栏再长出一个庞然大物。它真正的入口，是用户本来就熟悉的那排小小的消息操作按钮——**新增的两个图标，就是整个功能的主视觉**。

![消息操作栏：折叠仍留在上下文，隐藏移出后续上下文](assets/action-bar.png)

| 角色 | 颜色 | 用法 |
|---|---|---|
| Ink / 墨黑 | `#131722` | 正文、图标底层、标题字 |
| Paper / 冷纸白 | `#F2F5FA` | 画布与留白，让工具栏成为焦点 |
| Cobalt / 钴蓝 | `#3157F5` | 品牌与「折叠」；代表可逆的收起 |
| Coral / 珊瑚红 | `#D9434C` | 「隐藏」与危险操作；代表移出上下文 |
| Amber / 琥珀 | `#FFD166` | 只用于标题的高亮笔触，不抢功能含义 |

- **字形**：沿用截图中细线条、圆端点、1.8px 左右的描边图标语言。新图标直接采用插件操作栏里的「折叠 `chevrons`」和「隐藏 `eye-off`」两个轮廓。
- **图标**：深墨色圆角方块里，是一条缩小的白色消息工具栏——左边钴蓝按钮是折叠，右边珊瑚红按钮是隐藏。市场列表里的 96px 小图也能一眼看出这是「工具栏里的两个新动作」。
- **字体**：大标题用 `Noto Serif SC` 900 做安静的编辑感；UI 与正文用 `Noto Sans SC`；版本号、分区与说明标签用 `Cascadia Mono`。
- **界面**：插件面板只使用 DSH 的 `--dsw-alias-*` 主题变量；浅色和深色主题都跟随宿主，不硬编码页面颜色。

所有视觉源文件都在 [`design/`](design/)：`icon.html`、`cover.html`、`action-bar.html`、`fold-vs-hide.html`、`topic-panel.html`。重新导出：

```powershell
node design/render-assets.mjs
```

主题面板截图使用生产环境的 `client.js` 样式（`design/sync-ui-css.mjs` 会原样同步到 `design/pruner-ui.css`），对话内容为专门编写的示例数据，不来自任何用户的真实会话。

## 用法

### 每条消息的两个按钮

每条用户消息与已完成的助手回答的操作栏里，新增两个图标：

| 动作 | 聊天流 | 后续模型上下文 | 原始日志 | 恢复 |
|---|---|---|---|---|
| 折叠 | 收起 | 保留 | 保留 | 随时展开 |
| 隐藏 | 收起 | 移出 | 保留 | 仅恢复显示，不能自动回到上下文 |

![折叠与隐藏的区别：折叠仍会带上，隐藏不再发送给模型](assets/fold-vs-hide.png)

- 隐藏前会有确认，避免误把仍在主线里的内容移出上下文。
- 隐藏通过追加 DSH 原生 `surface replacement` 把目标节点替换为空 system 节点；不修改或删除原事件，也不是自定义 Session 事件。
- 状态为「不在上下文」只说明模型当前没看到这段消息，可能来自本插件的隐藏，也可能来自 DSH 自身的压缩。

### 主题管理面板

点击会话标题栏里的 **「隐藏无用对话」**：

![隐藏无用对话主题管理面板界面示意：四个主题选项、主干与分支、可勾选的对话段落](assets/topic-panel.png)

*界面示意 · 示例对话与样例数据*

- **生成主题选项**：用当前默认 DSH 模型阅读对话段落摘要，归纳成多个主题；默认第一个为主干。无可用模型或超时，首次整理退回本地分段；已有主题与手动归类不会被失败的重试覆盖。
- **选主干 / 分支**：任意非主干主题都可「设为主干」，其余自动成为分支。
- **勾选归类**：勾选若干对话段落，用悬浮的批量栏归入某主题或移出主题；也可逐条用下拉框调整。
- **主题批量操作**：折叠 / 展开整个主题、隐藏并移出上下文、恢复显示（只恢复界面可见性）。
- **自定义主题**：新建、重命名、删除主题；删除只把段落移回「未归类」。

## 隐私、数据与边界

- 仅管理**用户消息**与**助手文本回答**。系统提示、工具过程与自动注入上下文不在列表里，也不会被隐藏操作改动。
- 主题归属、折叠与恢复显示状态保存在本机 `DSH_HOME/storages/less-context-buttons/state.v1.json`；旧版 `storages/conversation-pruner/` 中的状态会在首次启动时自动迁入。
- 隐藏是单向的上下文操作：可在面板里「恢复显示」以便回看，但不会自动重新进入后续上下文。需要把隐藏内容送回模型时，请使用原始日志新建或分叉会话。
- 当前实现只对已经载入的实时 Session 执行隐藏。
- 主题整理会把**每段对话的摘要**交给当前 DSH 默认模型（超长对话最多取前 450 段、每段约 230 字）。不会把数据发往其他第三方服务。
- 市场截图与封面声明在 [`screenshots.json`](screenshots.json)，图像资源在 [`assets/`](assets/)。

## 开发与验证

```powershell
# 16 项单元 / HTTP / 客户端契约测试
node --test --test-isolation=none tests/*.test.mjs

# 使用已安装的 DSH 0.4.0-rc.1 会话代码校验表面替换、日志校验与派生消息
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE scripts/real-surface-check.mjs
```

DSH 0.4.0-rc.1 实测已确认：客户端 slot 注册为 active（消息两个动作、标题栏入口、overlay 面板），标题栏统计与消息操作栏在运行中的 Desktop 窗口可见；旧版本留下的隐藏 tombstone 仍能从真实 0.4 Session 日志中被 `collectPrunedMarkers` 识别。隐藏是单向上下文操作，完整隐藏闭环通过 16 项测试与已安装 DSH 原生 `validateSessionLog` / `foldSurface` / `deriveEventMessage` 校验。

实现细节见 [docs/DETAIL.md](docs/DETAIL.md)。

## 许可

[MIT](LICENSE) © 2026 B3DDD
