# Orca 源码调研

基线取自 [PRD 第 9 节](../plan/AgentResume-PRD.md#harness)指定的 [stablyai/orca `7ac8290d`](https://github.com/stablyai/orca/tree/7ac8290d5c7c78d11f7817829240b2ca96d7662b)。通过 GitHub 读取该提交的目录和 30 个相关源码文件，逐一比对 Git blob ID。下文记录静态源码行为及对 AgentResume 的建议，未运行 Orca，未验证其安装包或账号登录。

**优先借鉴三处设计。** 先显示可手动编辑的界面，再探测本机 Agent。把 Agent 能力与启动方式分开。用应用自己的会话记录串起不同 Harness 的原生会话。

## 桌面启动与本机发现

| 核对点 | Orca 的实现 | 在 AgentResume 中怎么用 |
| --- | --- | --- |
| 首屏 | Electron 主进程执行[启动预检](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/index.ts#L170-L184)、[注册 IPC 并初始化](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/index.ts#L229-L239)。[Windows 启动函数](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/startup/shell-environment/windows-desktop-shell-path-startup.ts#L18-L34)先开窗，后台服务等待 Shell 环境就绪及首屏加载完成。5 秒兜底仅针对首屏等待。 | 首页和手动编辑不等待 CLI。Agent 设置单独展示检测进度、失败原因和重试。 |
| Windows 路径 | [Shell 选择](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/startup/shell-environment/windows-shell-path-hydration.ts#L128-L149)区分 PowerShell、pwsh 与 Git Bash。[路径合并](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/startup/shell-environment/windows-shell-path-hydration.ts#L95-L124)用请求序号丢弃过期探测结果。[启动变量](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/startup/shell-environment/hydrate-shell-path.ts#L30-L40)兼容 `Path` 和 `PATH`。 | 从开始菜单启动时也要找到终端里安装的 CLI。先查继承环境，按需补探，优先保留用户原有命令顺序。重新检测时废弃旧结果。 |
| 跨平台回退 | [安装目录表](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/shared/shell/command-resolution/system-cli-install-dirs.ts#L4-L73)覆盖用户目录、版本管理器、Windows 独立安装路径、macOS Homebrew、Linuxbrew 和 Snap。[异步命令解析](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/shared/shell/command-resolution/node-cli-command-async-resolution.ts#L119-L158)只在一轮查找内共享结果。 | 只补充首批支持的程序所需目录。记录实际命中的可执行路径，用同一路径探测与启动。安装或更新后可立即重新发现。 |
| 安装判断 | [安装探测](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/preflight/installed-agent-detection.ts#L105-L151)按运行环境汇总命令，处理自定义路径、附加依赖与托管安装。本机与 WSL 分开。 | Windows 原生先行。分别核对 Harness CLI、所需适配器及运行环境，不把仅在 WSL 可用的程序当成 Windows 原生可用。 |

## 登录、协议与工具

- **登录。** Orca 的[托管 Codex 登录](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/codex-accounts/login/codex-login-session.ts#L269-L295)使用 `login` 或 `login --device-auth`，Windows 有交互式控制台分支。[Claude 登录](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/claude-accounts/sign-in/claude-login-session.ts#L47-L82)运行 `auth login --claudeai`，支持取消和登录链接处理。AgentResume 优先沿用用户现有登录态，只在用户选择登录时启动对应流程。不要复制托管账号目录、凭据或全局配置。登录完成后再次检测会话和工具。
- **适配器。** [注册表](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/providers/structured-agent-registry.ts#L31-L51)检查重复注册和已声明能力所需方法，[路由器](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter-router.ts#L32-L55)按会话找到负责它的适配器。该版本的 [ACP 启动列表](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/acp/launch/acp-launch-registry.ts#L197-L224)包含 OpenCode、Gemini、Qwen Code 等。Codex 有独立的 [app-server 连接](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/codex/app-server/codex-app-server-connection.ts#L43-L68)，Claude 有独立的 [SDK 启动选项](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/claude/structured/launch/claude-structured-acquisition-launch.ts#L140-L155)及[子进程管理](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/claude/child-process/claude-agent-sdk-process-spawn.ts#L92-L127)。不能据此推断两个 CLI 安装后均可直接执行 ACP 握手。
- **工具与指令。** [ACP 工具组装](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/acp/launch/acp-structured-launch-mcp.ts#L42-L85)分别取得已有 MCP 和宿主提供的工具再组合。[指令投递](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/acp/launch/acp-instructions.ts#L85-L120)会因 Agent 能力和会话生命周期而变化。AgentResume 按 [PRD 第 6 节](../plan/AgentResume-PRD.md#tools)优先走 ACP，区分发现程序、能启动、已认证、能对话和可提交简历。新建、恢复或切换时重新绑定该简历的工作目录与内置 MCP。写入工具缺失时保留对话和手动编辑，禁止回退为直接覆盖正式文件。

## 会话持久化与切换

1. **分别保存可见历史和原生关联。** Orca 的 [SQLite 日志库](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-journal/database/journal-database.ts#L63-L90)把[应用会话与原生标识](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-journal/database/journal-domain-schema-001.ts#L5-L15)、[消息条目和顺序](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-journal/database/journal-domain-schema-001.ts#L93-L146)拆开存储。建议由应用会话 ID 关联简历及消息，每次切换另记 Harness、原生会话 ID 与切换位置。原生恢复失败时仍能阅读本地历史，明确标记未恢复。
2. **限定切换的作用范围。** [切换记录](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/runtime/agent-session/records/agent-session-record-provider-switch.ts#L50-L95)要求原进程已释放当前会话，切回时还检查账号与上下文边界。[切换提交](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit.ts#L169-L230)先改记录再写分隔消息，[重开时补写](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts#L201-L225)避免重复。建议同一条会话在旧任务完成或用户停止后切换。其他会话仍可并行，用户可继续手动编辑。后台写入按任务启动时绑定的简历执行，禁止根据当前页面推断目标。
3. **有限交接。** [交接内容生成](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts#L253-L321)限制扫描范围和回复大小，排除本次输入与状态分隔项。新 Harness 的首个普通回合可接收必要的目标及对话摘录，并重新读取当前 `resume.json`。不传递原账号权限、审批或运行中任务。换模型也不能扩大权限，参见[权限兼容检查](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts#L153-L173)。

## 需要在 AgentResume 实测的情形

对照 [A10–A12、A18、A20–A22、A24](../plan/AgentResume-PRD.md#acceptance)，用虚构简历验证以下场景。

- Windows 从开始菜单和终端分别启动，覆盖带空格及中文的安装路径、独立可执行文件和 npm 命令包装脚本。缺少适配器或登录被取消时，输入和附件仍在。
- 简历 A 的任务运行中打开 B，待任务完成后只有 A 的文件、版本和会话更新。在 A 切换 Harness、重启、模拟原生会话丢失，检查切换提示只出现一次。
- 保留用户原有 MCP，再验证三个业务工具和工作目录。仅能聊天而无写入能力时，磁盘文件和有效历史都不变。
