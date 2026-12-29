# P3 工作台 Agent 对话

P3 先打通一条路径。用户在简历 A 中发消息，Agent 读取目录里的素材并提交修改。即使用户已经切到简历 B，保存、预览和回执仍归 A。判断是否保存成功，以文件服务的回执为准。

## 代码分工

主进程文件位于 [desktop/main/](../../desktop/main/)。排查问题时先区分找不到程序、协议不兼容、会话失效和文件写入失败。

| 改动点 | 入口与职责 |
| --- | --- |
| 工作台与 IPC | [AgentPanel](../../src/components/agent/AgentPanel.tsx) 展示会话。[useDesktopAgent](../../src/lib/desktopAgent.ts) 按简历关联 ID 和状态版本接收更新。`agent-ipc.cts` 校验调用来源，按简历关联 ID 查找 `AgentThreads`，再按对话 ID 路由命令。 |
| 本机程序 | [agent-providers.json](../../desktop/main/agent-providers.json) 声明程序名、路径变量、登录命令和可选适配器。[agent-runtime.cts](../../desktop/main/agent-runtime.cts) 定位 CLI 并准备子进程环境。Windows 优先使用原生程序，避开 npm 的 Shell 包装脚本。 |
| 进程与协议 | [agent-rpc.cts](../../desktop/main/agent-rpc.cts) 负责子进程、请求配对、超时和退出。[agent-driver.cts](../../desktop/main/agent-driver.cts) 选择驱动。[agent-protocol.cts](../../desktop/main/agent-protocol.cts) 定义会话、设置、审批和事件的公共类型。 |
| Codex | [codex-driver.cts](../../desktop/main/codex-driver.cts) 直接启动本机 `codex app-server`，通过 stdio 交换 JSON-RPC 消息。[codex-events.cts](../../desktop/main/codex-events.cts) 处理增量、工具和审批，[codex-settings.cts](../../desktop/main/codex-settings.cts) 生成当前线程可选参数。 |
| Claude Code | [acp.cts](../../desktop/main/acp.cts) 通过随应用打包的 `claude-agent-acp` 连接本机 CLI。延续 ACP v1 的能力协商、设置与权限请求，和 Codex 共用 [AgentState](../../desktop/bridge.d.cts)。 |
| 会话与恢复 | `agent-session.cts` 编排连接、发送、模型切换、权限请求、停止和回执。`agent-history.cts` 在应用数据目录的 `resumes.sqlite` 分开记录本地消息与各 Agent 的原生会话 ID。 |
| 工具与保存 | [MCP 子进程](../../desktop/mcp/agentresume.cts) 转发工具请求。`agent-channel.cts` 校验会话通道，`agent-edit.cts` 定义工具参数并应用修改，`library.cts` 复用 [P2 文件与历史](desktop-p2.md)的保存流程。 |

## 一次修改如何生效

1. 发送前先保存当前表单。主进程从 `ResumeLibrary.agentTarget` 取得关联 ID、目录和目录身份。新建和恢复会话都以该简历目录为 `cwd`，绑定当前会话的 MCP 通道。
2. 用户消息交给所选 Agent。回复增量、工具状态和待确认的审批请求按会话回到面板。参考 [Orca 按会话路由适配器](https://github.com/stablyai/orca/blob/7ac8290d5c7c78d11f7817829240b2ca96d7662b/src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter-router.ts#L32-L55)，后台任务始终使用发起时的会话，切换页面不会改变目标。
3. Agent 通过 `commit-resume` 传入局部 `changes` 或完整 `document`，工具不接受目标路径。主进程在该简历的保存队列中重新核对目录身份、读取最新文件、应用并校验整份结果。优先按条目 ID 修改，以保留同时发生的其他字段编辑。
4. 文件发生变化时，保存后记录快照并通知预览，无需等整轮回复结束。内容无变化、未保存、已保存但快照失败分别反馈。停止会撤销待处理请求，已落盘的修改保留。

## 连接与退出

探测阶段只检查本机程序和所需文件。连接后，界面区分登录状态和本次 MCP 通道的 `tools/list` 就绪状态。明确未认证时，用户在终端登录后再连接。每个会话使用独立通道和临时凭证。

- **Codex App Server** 通过 `initialize` 和 `initialized` 握手，调用 `account/read` 获取登录状态，使用 `config/read`、`model/list`、`configRequirements/read` 读取配置、模型目录和托管限制。新建和恢复线程时用 `developerInstructions` 追加简历指引，按 `mcp_servers.<name>` 单项注入内置服务，避开已有名称。保留本机配置和原生权限，不改写用户配置文件。
- **Claude Code ACP** 通过 `initialize` 协商能力，处理 `auth/status_update`。在会话参数中附加 `mcpServers`，支持时使用 `systemPrompt` 追加指引，否则补入首条普通消息。斜杠命令保留原文。
- **发送与停止** Codex 发出 `turn/start` 后，等待同一线程、同一轮次的 `turn/completed`，停止使用 `turn/interrupt`。Claude Code 使用 `session/prompt` 和 `session/cancel`。断开连接会撤销待处理的审批和 MCP 通道。退出或改名时等待子进程释放目录，超时仅清理本次启动的进程树。

## 原生工具、权限审核与执行记录

**先验证工具能否实际运行。** 在 Windows 上，从 Codex 桌面程序启动的预览版可能继承 `CODEX_WINDOWS_REGISTERED_CORE`。独立安装的 Codex CLI 0.172.0 继承这个标记时，本机的只读命令会报 `app runtime provisioning service is unavailable`。移除另一个变量 `CODEX_APP_RUNTIME_CLI_PATH` 没有解决问题。用同一 CLI、同一份虚构文件和只读沙箱对照，去掉注册标记后读取成功，加回后失败，再去掉再次成功。

[启动层](../../desktop/main/agent-runtime.cts)仅在独立 Codex CLI 的子进程环境中排除这个宿主标记。保留用户的配置目录、权限配置、沙箱及 MCP 环境，原生审核仍决定是否可以读取目录外素材。构建后可运行 `node tests/desktop-codex-command.mjs`，使用与桌面端相同的 CLI 和环境，通过 [app-server 的 command/exec](https://developers.openai.com/codex/app-server/#command-execution) 读取随机标记，不创建对话、不发送模型请求。这项验证独立于登录、模型列表及内置 MCP 就绪检查。

**原生事件。** 按线程 ID 和轮次 ID 接收消息，按消息项 ID 补齐文本。Codex 随后要求隐藏某段输出时，同步替换本地显示和历史。服务端的 [`serverRequest/resolved`](https://developers.openai.com/codex/app-server/#approvals) 按请求 ID 移除失效审批，其他审批保留排队顺序。当前线程收到 `thread/closed` 会退出就绪状态。恢复时遇到仍有任务运行、系统异常或无法直接接收输入的线程，会保留原绑定并提示重新连接。

**参考实现。** T3 Code 和 Orca 对 Codex 使用原生 App Server，对 Claude Code 使用原生 SDK。AgentResume 此次只替换 Codex 通道。以下对照用于核对协议行为，具体可用功能以本机 CLI 和当前应用支持的交互为准。

- 当前实现参考 [T3 Code 逐项挂载 MCP](https://github.com/pingdotgg/t3code/blob/b719fe693478a8d731cdbe30a52ae69aa6414ba7/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L1996-L2015)与 [Orca 的 MCP 工具授权识别](https://github.com/stablyai/orca/blob/d779343132b1661b5d5e8b6c8f05e38add334788/src/main/codex/structured/prompts/codex-mcp-tool-approval.ts#L6-L25)。仅向该线程添加内置服务，不改写全局 MCP 列表。
- [T3 Code 的 Codex 启动](https://github.com/pingdotgg/t3code/blob/636bf301da9a48f3c2ae52706241224857d2b353/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L2453-L2508)和 [Claude 工具预设](https://github.com/pingdotgg/t3code/blob/636bf301da9a48f3c2ae52706241224857d2b353/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L17464-L17508)分别处理运行目录、配置与工具。[自动审核拒绝](https://github.com/pingdotgg/t3code/blob/636bf301da9a48f3c2ae52706241224857d2b353/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L7004-L7015)通过目标 ID 关联到原命令。[ACP 收尾逻辑](https://github.com/pingdotgg/t3code/blob/636bf301da9a48f3c2ae52706241224857d2b353/packages/provider-acp/src/server/adapter.ts#L10973-L10990)单独处理被中断的工具。
- [Orca 的原生配置](https://github.com/stablyai/orca/blob/056eb1870b97a90530789720b380fb3398a02f19/src/main/codex/structured/launch/codex-structured-launch-resolution.ts#L237-L305)避开同名 MCP，选择沿用用户设置时不覆盖原权限。[审核拒绝提示](https://github.com/stablyai/orca/blob/056eb1870b97a90530789720b380fb3398a02f19/src/renderer/src/components/native-chat/messages/notices/NativeChatAutoReviewDenialRow.tsx#L17-L56)可展开查看原因。[一次性批准重试](https://github.com/stablyai/orca/blob/056eb1870b97a90530789720b380fb3398a02f19/src/main/codex/structured/session-lifecycle/codex-auto-review-approval.ts#L4-L15)要求原会话与原生接口。AgentResume 暂未提供这一操作，已拒绝的审核不会自动转成授权请求。

**工具状态。** Codex 事件与 ACP 更新共用[工具状态转换](../../desktop/main/agent-tools.cts)，区分失败、拒绝、中断和未确认。关联到同一工具的拒绝只记一次，审核通过本身不代表命令执行成功。正常回合结束仍无结果的工具标为未确认，明确停止时标为中断。历史保留已知的失败原因或退出码。权限请求、简历保存回执和会话错误单独显示。

## 对话中的执行过程

[T3 Code](https://github.com/pingdotgg/t3code/blob/c9992461e0b3eed76e9eaf8eaf6427793cede059/apps/web/src/session-logic.ts#L410-L418) 同时保留命令和原始输入。[Orca](https://github.com/stablyai/orca/blob/fd450c0c9107e5b8400520b271dc423907b82322/src/shared/native-chat/tools/native-chat-command-row.ts#L26-L58) 为单行预览单独生成短标题。[展开行](https://github.com/stablyai/orca/blob/fd450c0c9107e5b8400520b271dc423907b82322/src/renderer/src/components/native-chat/tools/lines/NativeChatToolLine.tsx#L62-L74)仍能看到命令原文。

- [对话组件](../../src/components/agent/timeline/Conversation.tsx)按每轮消息记录的 Agent 选择展示组件。消息正文、保存回执与错误共用[基础组件](../../src/components/agent/timeline/SharedTurn.tsx)。Claude Code 和缺少详情的旧记录沿用[通用工具记录](../../src/components/agent/AgentToolActivity.tsx)。切换输入框中的 Agent 不会改变历史消息的样式。
- [Codex 回合](../../src/components/agent/timeline/codex/CodexTurn.tsx)用原生耗时标记处理过程，实时会话未返回耗时时用本轮实测时间。收起时仅隐藏标为 `commentary` 的进度说明和工具行。最终答复、未分类文字和保存结果继续显示。
- [命令和技能](../../src/components/agent/timeline/codex/CodexTools.tsx)按事件顺序展示。连续命令默认折叠，展开后逐行显示简短命令，再点单行查看原文。遇到文字、技能或其他工具就结束分组。[技能识别](../../desktop/main/codex-activity.cts)依据读取 `SKILL.md` 的操作，状态来自这次读取。仅在输入中指定技能不会显示为已完成。
- Codex 的 `subAgentActivity` 按子线程 ID 合并启动、交互、中断和完成事件，用 `agentPath` 的末段生成显示名称。子 Agent 单独显示在命令组前，不计入命令条数，也不会把同一轮连续命令拆开。实时事件和历史读取使用相同的处理逻辑。
- Codex 的 `command` 原文保存在本地会话库，包括路径、参数、管道和换行。行内预览可去掉已识别的 Shell 启动参数并截短首行，原文不作替换。命令本身可能包含私密数据。诊断日志不记录命令原文，展示字段不收集终端输出、文件补丁或 MCP 参数。

## 历史会话与原生恢复

- 右侧「历史会话」按当前简历列出 AgentResume 记录的对话。可按首条用户消息生成的标题或 Agent 名称搜索。选择时立即展示本地历史。若当前原生上下文存在缺少展示详情的旧工具记录，后台通过本机 Codex App Server 只读补全。新对话共享当前简历文件，单独保存消息与各 Agent 的原生绑定。旧版只有一条时间线，升级时整条迁入，不能推断旧的分界。
- [AgentThreads](../../desktop/main/agent-threads.cts) 记录选中项和各对话的运行状态。消息、授权、停止和设置操作都带上发起时的对话 ID。切换不会中断后台任务或抢回焦点。草稿按简历和对话分开保存在窗口内存，关闭应用后不恢复。参考 [T3 Code 的原生绑定](https://github.com/pingdotgg/t3code/blob/2c71ea4dcfba198eb8d1d4dd2d9ffb1676811e22/apps/server/src/persistence/Migrations/OrchestrationV2/ProviderSessionBindings.ts#L7-L24)、[草稿隔离](https://github.com/pingdotgg/t3code/blob/2c71ea4dcfba198eb8d1d4dd2d9ffb1676811e22/apps/web/src/composerDraftStore.ts#L1804-L1825)和 [Orca 的历史范围](https://github.com/stablyai/orca/blob/1e5e0bc07fc3d2a495250322cb5b7086e617caf0/src/renderer/src/components/native-chat/native-chat-session-history-scope.ts#L3-L8)。
- 先等待旧进程退出并核对目录身份。Codex 新对话使用 `thread/start`，已有绑定使用 `thread/resume`。旧版 Codex ACP 保存的原生 ID 就是 `thread.id`，可直接复用。恢复时指定 `excludeTurns`，面板从本地记录还原历史，避免重复回放。线程被占用时先在原客户端断开连接，再重试。已发送过消息的线程无法恢复时保留原绑定，由用户决定继续方式。不会静默切回 ACP 或重发消息。
- 打开或选择旧会话时，[历史读取](../../desktop/main/codex-driver.cts)仅初始化临时只读客户端，用 `thread/read` 核对原生线程 ID 和工作目录。不会调用 `thread/resume`、挂载简历 MCP 或启动模型回合。关闭应用、变更目录或主动连接会取消这次读取。主动重连时仍可补全缺失记录。
- [历史补全](../../desktop/main/codex-history.cts)通过 `thread/turns/list` 每页读取两轮，翻页预算为 6 秒。仅当双方的提问、回答和工具顺序能唯一对应时，才补写展示字段。遇到重复、超时或接口不可用时保留原记录。此过程不重发消息、不执行工具、不改变会话顺序。
- Claude Code 优先使用 `session/resume`，未声明支持或返回方法不存在时才改用可用的 `session/load`。忽略恢复期间的旧消息与工具回放。参考 [T3 Code 的 ACP 恢复分支](https://github.com/pingdotgg/t3code/blob/2c71ea4dcfba198eb8d1d4dd2d9ffb1676811e22/packages/provider-acp/src/server/AcpSessionRuntime.ts#L1098-L1140)。
- 明确选择「依据历史继续」后，在同一条本地对话中建立新的原生上下文。下一条普通消息携带近期问答文字，最多 12 条、合计约 8000 字符。跳过工具、系统提示、未回答的问题、斜杠命令及其回复。选择此项本身不发消息。此前因恢复失败而未发出的原话可以在输入框确认后再发送。

## 工作台布局

工作台在 1280px 及以上宽度提供独立的 Agent 分隔条，鼠标拖动或聚焦后使用方向键调整。收起再打开时沿用之前的比例。窄窗口采用覆盖显示，保留简历预览的可用宽度。

鼠标进入白色简历纸面时，[悬浮工具栏](../../src/components/preview/DesktopPreviewToolbar.tsx)出现在可见纸面的底部，移到灰色留白或其他面板就隐藏。工具栏保留模板、单页、复制、栏目、编辑和预览，窄分栏下只显示图标。收起预览后，从顶栏的「展开预览」恢复。工具栏位于导出内容之外，不参与纸张缩放或分页计算。

## 调整会话参数

工作台的[模型弹窗](../../src/components/agent/AgentModelPicker.tsx)参考 [T3 Code 的弹窗布局](https://github.com/pingdotgg/t3code/blob/90e8b2e9a45af61ab54261950c0e436c4e5f8dbd/apps/web/src/components/chat/ProviderModelPicker.tsx#L483-L535)和[底栏操作](https://github.com/pingdotgg/t3code/blob/90e8b2e9a45af61ab54261950c0e436c4e5f8dbd/apps/web/src/components/chat/ComposerModelEffort.tsx#L762-L780)。切换 Agent 后，用户明确连接该程序才会读取它的可用设置。搜索与收藏按当前 Agent 展示，选中模型后仍可继续调整参数。

- Codex 由打开线程时的实际设置和模型能力决定显示内容。模型标识优先使用目录的 `model`，缺失时使用 `id`。思考强度来自 `supportedReasoningEfforts`，速度优先使用 `serviceTiers`，兼容旧目录的 `additionalSpeedTiers`。参考 [T3 Code 的能力映射](https://github.com/pingdotgg/t3code/blob/636bf301da9a48f3c2ae52706241224857d2b353/apps/server/src/provider/CodexProvider.ts#L286-L348)和 [Orca 的模型目录](https://github.com/stablyai/orca/blob/056eb1870b97a90530789720b380fb3398a02f19/src/main/codex/structured/catalog/codex-structured-model-catalog.ts#L58-L85)。
- Codex 只把用户主动选择的参数附在该线程的下一次 `turn/start`。选项受托管策略限制，切换模型会移除不支持的档位。仅打开面板或调整思考强度不会改写权限。Claude Code 依照 ACP 返回的配置选项更新，布尔值保留协议类型，旧版模式使用 `session/set_mode`。完全访问或跳过权限确认需要二次确认。

## 验证方法

完整命令和打包路径见[桌面测试说明](../../tests/README.md#desktop-and-agent-sessions)。用 `pnpm desktop:build` 构建后，按目的选择检查。

| 范围 | 检查方法与判定 |
| --- | --- |
| 离线回归 | `pnpm test:desktop` 在临时目录使用模拟 App Server 和 ACP 对端，以及真实 MCP 子进程。检查消息增量去重、跨线程隔离、原生绑定沿用、审批、停止后拒绝迟到的写入、设置与工具回执。 |
| 命令环境 | `node tests/desktop-codex-command.mjs` 单独核对只读命令能否取得虚构文件的随机标记。 |
| 桌面连接与设置 | 指定解包程序后运行 `pnpm test:desktop-agent-live --connect codex`，检查连接、工具就绪与空会话重启。改用 `--settings` 检查可用的思考强度和速度选项能否切换、恢复原值。这两项不发消息，无法验证模型实际收到的参数。 |
| 真实编辑 | `--foreground` 检查直接发送、手改和预览，`--live` 检查切换到 B 后任务仍只写入 A。两者均使用虚构简历、发送一次模型请求，核对局部提交、版本记录和重启恢复。将 `codex` 换成 `claude` 可回归 Claude Code。 |
| 旧原生线程 | 将 `AGENTRESUME_TEST_LEGACY_EXE` 设为旧版可执行文件路径，`AGENTRESUME_TEST_EXE` 指向新版。`--live codex` 会用旧版在临时用户目录里发起一次编辑，正常退出，再用新版打开同一份测试数据。核对原生 ID 保持一致，连接后未重复追加消息或改写简历。旧版迁移需单独验收，当前版本创建的新线程重启测试不能覆盖这一步。 |

真实连接会创建原生会话，发送消息可能消耗模型额度。测试仅记录状态和脱敏类别，不记录个人简历、账号凭据或完整对话。

## Windows 验证记录

### Codex 原生 App Server

在 Windows x64、Electron 45.5.0、Codex CLI 0.172.0 上验证。均使用独立应用数据目录、虚构简历和随机生成的复盘内容。

- 实际执行 `command/exec`，在只读沙箱中读到随机标记。Codex 与 Claude Code 都完成登录检测、模型读取、内置 MCP 就绪和空会话重启重连。该次分别返回 9 个和 5 个模型。Codex 的思考强度和速度在面板中切换后恢复原值，权限未变。
- **新对话。** 原生驱动收到请求后，用户同时手改简历 A 的电话并切到简历 B。Codex 从 A 目录的 `review.md` 取得随机标记，只更新 A 的第二项项目描述。第一项、手改电话和 B 的内容均符合预期。返回 A 能看到预览和保存回执，历史中有手动版本与一次 Agent 保存。重启后重连成功，未重复发送、回放或写入。
- **旧对话。** 旧版 `release-p3-tools-stable` 通过 Codex ACP 完成一次真实编辑并退出。新版 `release-p3-native-verified` 以同一测试数据目录重连原生线程。对比前后的 SQLite 记录，本地对话 ID 和原生线程 ID 都保持一致，回执及文件未重复写入。没有使用用户的个人对话。
- **离线覆盖。** 用模拟服务核对模型、速度、推理强度参数和权限边界。验证并发审批撤销、跨线程与跨轮次通知隔离、原生会话被占用、线程关闭、已提交后进程退出、已停止的工具无法继续写入。真实服务未逐一触发这些异常。
- **桌面回归。** 解包版共检查 107 个用例。并行运行时有两项界面用例失败。按 `pnpm test:desktop` 默认串行重跑通过 106 项，包含历史菜单、编辑、会话和 PDF 导出。唯一失败的悬浮工具栏测试在面板切换时读到空坐标，改成在同一帧确认纸面和容器可见后，在同一构建上单独复测通过。桌面 TypeScript 编译与生产构建通过。Web 类型检查与 `229afc4` 基线均为相同的 40 条诊断。

### 切换协议前的历史结果

以下记录来自 Codex 和 Claude Code 均走 ACP 的版本。

基于 `229afc4` 后的 P3 工作树，Windows x64、Electron 45.5.0，使用 Playwright 操作解包后的实际桌面应用。两组真实测试均使用独立应用目录、虚构简历与随机生成的复盘文字。CLI 沿用本机认证。验证脚本只允许与第二个项目的 ID 和预期描述相符的单次工具授权。

| 程序 | ACP 适配器 | 本机返回的模型数 | 真实编辑与恢复 |
| --- | --- | --- | --- |
| Codex CLI 0.172.0 | codex-acp 2.18.0 | 9 | 后台切换、直接发送、预览、重启恢复通过 |
| Claude Code 2.1.353 | claude-agent-acp 0.120.1 | 5 | 后台切换、直接发送、预览、重启恢复通过 |

两款 Agent 都读取了测试目录中的 `review.md` 并只修改第二项描述，第一项与手动修改的电话保留。切到 B 后 A 的任务继续执行，B 文件内容不变。A 的历史包含手动保存和一次 Agent 保存。重启并重新连接后，原生会话加载没有重复追加消息或再次写入。模型数量仅代表本机这次返回值。

增加分栏拖动和会话参数后，Windows 解包版通过 `test:desktop` 清单中的全部 69 项测试。覆盖无 Agent 时的编辑和退出、分隔条鼠标及键盘调整、模型切换、草稿隔离、权限请求、文件保护和桌面 PDF 导出。两款真实 Agent 均在独立会话中完成速度和思考强度切换并恢复。此前 24 项预览回归通过，`pnpm test:ai` 通过 167 项、跳过 4 项。桌面和 Web 生产构建通过。桌面 TypeScript 编译通过，Web 全项目类型检查与基线均有 40 条相同诊断。

引入历史会话后，Windows 解包版通过全部 81 项桌面测试。Codex 和 Claude Code 分别通过真实适配器的空会话重启重连测试，未发送模型请求。原生会话占用、恢复方法回退、历史移交和并行授权用离线适配器验证。桌面测试通过临时用户目录检查草稿与搜索、重启后选中项和消息归属。上表中的真实编辑结果来自前一轮验证。

调整 Windows 启动环境和工具记录后，解包版通过 85 项桌面离线测试，覆盖审核关联、未确认状态、停止、历史升级、分组折叠及独立授权入口。两款真实 Agent 均通过空会话连接与重启检查。另用真实 Codex CLI 的只读命令接口验证了文件读取。本次未发送模型请求，工具状态与审批的界面用例使用模拟事件。

本轮对话展示变更通过 115 项离线测试和 4 项 Windows 解包版界面测试。使用虚构数据验证了单行预览与原始命令、工具分组、技能读取、子 Agent 事件合并、实时分组时保留已展开的命令详情、收起过程后保留回执和答复、Claude Code 通用样式与旧记录兼容。模拟 App Server 覆盖了打开、切换和重连时的补全流程，以及目录不匹配时停止读取。

在 Windows 解包版中另行打开一条已有的本机历史。确认未连接时就能自动显示原生耗时、子 Agent 状态和命令组，展开后可查看单条原始命令。核对了补写后的会话消息数和简历版本数，未发送模型消息或重新执行历史命令。

## 当前边界

同一份简历可并行运行多条对话，每条对话同一时间只执行一个任务。切换 Agent 时保留本地记录，分别使用各自的原生上下文。工具不可用时仍能讨论。业务指引要求 Agent 只通过提交工具修改正式文件，工具的目标校验只约束该通道，CLI 自带的命令和文件工具仍受其原生权限机制管理。

登录失效、拒绝、切换模型、工具缺失和取消等异常分支使用模拟协议验证。支持命令、文件、额外权限、MCP 工具确认、布尔及单选问题。当前授权界面无法处理自由文本、密钥、外部网址验证与持久策略修改，这类请求会取消或拒绝。工作台尚未提供完整的原生斜杠命令菜单。原生接口可用性取决于本机程序版本，尚未验证全部第三方 MCP 表单和 Skills、真实账号注销、无开发环境的安装包、macOS 或 Linux。跨 Agent 的上下文交接及关联外部会话安排在 P4，`read-document`、`import-resume` 安排在 P5。
