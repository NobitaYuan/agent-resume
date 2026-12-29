# T3 Code 源码调研

依据 [PRD 第 9 节](../plan/AgentResume-PRD.md#harness)固定的 [pingdotgg/t3code · a542d9c3](https://github.com/pingdotgg/t3code/commit/a542d9c372d8c9646d4bb379c985176a62bacc24)。已取回该 Git 提交并静态核对下列路径。此处记录源码行为与 AgentResume 的取舍，未启动 T3 Code，也未用它验证本机账号或工具。

**最影响选型的发现是 T3 Code 为同一个产品保留了不同接入路径。** 仅凭它支持 Codex 和 Claude Code，无法推断两个 ACP 适配器都具备同样的模型、指令、会话恢复和工具能力。AgentResume 仍按 PRD 优先接 ACP，先逐项验证，再决定是否需要原生适配。

## 接入边界

| 路线 | 固定提交中的实现 | 在 AgentResume 中的用法 |
| --- | --- | --- |
| Codex 原生 | [启动 app-server](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L2202-L2221)，分别传入[命名 MCP 配置](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L1929-L1954)与[附加上下文](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/provider/CodexDeveloperInstructions.ts#L42-L66) | 用作原生能力对照。发现 `codex` 命令后，还要识别可用的 ACP 适配器 |
| Claude Code 原生 | [Claude Agent SDK](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L78-L94) 采用 [claude_code 预设追加指令并传 MCP](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L2887-L2907) | SDK 的 `append` 属于这一条路径，不能据此给 ACP 会话无条件发送系统提示词 |
| ACP | [Registry 适配器](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp-registry/src/server/adapter.ts#L219-L278)按实例、命令和实现差异选择行为，给 Claude ACP 单独设置实验标志 | 保留每个实例的能力和启动参数。先测适配器默认配置，避免全局设置实验开关 |

## 桌面端如何启动和恢复

1. **进程。** [桌面窗口](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/desktop/src/window/DesktopWindow.ts#L522-L536)通过 preload 暴露接口，关闭页面 Node 集成并隔离上下文。[后台进程管理器](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/desktop/src/backend/DesktopBackendManager.ts#L522-L546)单独启动后端，再[等待就绪信号](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/desktop/src/backend/DesktopBackendManager.ts#L639-L668)。AgentResume 可先由桌面主进程管理本地服务和子进程，页面只消费状态与事件。首版无需复刻 T3 的独立 HTTP 后端或远程访问机制。
2. **发现与引导。** [状态探测](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-core/src/server/snapshotProbe.ts#L100-L107)分别返回安装情况、版本、运行状态和认证。[首次设置](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/web/src/components/onboarding/WelcomeAgentSetup.tsx#L139-L172)组织安装及登录，[安装后复查](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/provider/VendorCliInstallation.ts#L384-L407)重新[解析路径并运行版本探测](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/provider/VendorCliInstallation.ts#L184-L221)。AgentResume 要分清“已发现 CLI”“适配器可启动”“已认证”“简历工具可调用”。失败时保留输入，允许跳过并继续手动编辑。
3. **Windows。** [Claude 原生驱动](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/provider/Drivers/ClaudeExecutable.ts#L75-L112)辨认脚本入口，查找实际 exe 或 JS 文件。这个解析器针对 Claude SDK，其他适配器需按各自的实际入口启动。测试应从桌面快捷方式启动，覆盖中文和空格路径、缺失入口、取消、应用退出时的[子进程树回收](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/AcpSessionRuntime.ts#L938-L967)。
4. **会话。** T3 将[应用线程与提供方会话的绑定](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/persistence/Migrations/OrchestrationV2/ProviderSessionBindings.ts#L7-L25)和[运行状态与恢复游标](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/server/src/persistence/ProviderSessionRuntime.ts#L28-L41)分别记录。应用应保留本地可见消息、简历目录关联及各实例的原生会话标识。[恢复分支](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/adapter.ts#L10673-L10708)按协商能力在 `load` 与 `resume` 间选择。恢复失败时标明原生上下文丢失，保留本地历史，不把回放事件重复追加到时间线。

## 从会话到工具提交

- **固定目标。** [新建、加载、恢复](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/AcpSessionRuntime.ts#L2652-L2700)均显式提供 `cwd` 与 `mcpServers`。AgentResume 从会话关联取得目录，工具只使用绑定目标。切换界面、换模型、恢复或新开会话都要验证不会把 A 简历的提交写入 B。
- **工具。** T3 在[每种传输的工具列表](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/adapter.ts#L1286-L1344)中保留用户 MCP，并按[协商结果](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/AcpSessionRuntime.ts#L2306-L2324)选择 ACP、HTTP 或 stdio。AgentResume 首版以本地 stdio 挂载 `agentresume`，保留用户配置。先证明 `commit-resume` 只改目标条目且写入失败不返回成功，再加入另外两个业务工具。T3 的网关和工具代理不属于这条最短验证路径。
- **提示词。** 该提交的 [ACP 会话字段](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/AcpSessionRuntime.ts#L2326-L2338)与[发消息前处理](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/adapter.ts#L12186-L12203)表明，它会在[首条普通消息或能力变化时补充指引](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-core/src/server/orchestrationInstructions.ts#L113-L147)，跳过斜杠命令。按 [PRD 第 6 节](../plan/AgentResume-PRD.md#tools)，支持会话系统指令的实现优先追加。不支持时采用这条回退路径。普通消息只能引导行为，不能强制阻止直接写文件。

## 模型弹窗

[来源及搜索](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/web/src/components/chat/ModelPickerContent.tsx#L996-L1075)按实例和模型定位选项，[带参数栏时保留弹窗](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/web/src/components/chat/ProviderModelPicker.tsx#L239-L250)以便连续调整。[布局](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/web/src/components/chat/ProviderModelPicker.tsx#L486-L530)在窄屏允许纵向排列，[底栏](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/apps/web/src/components/chat/ComposerModelEffort.tsx#L755-L772)容纳速度和权限。[实际选模](https://github.com/pingdotgg/t3code/blob/a542d9c372d8c9646d4bb379c985176a62bacc24/packages/provider-acp/src/server/adapter.ts#L10784-L10810)优先使用会话配置项，兼容旧模型列表与切换方法。首页和工作台共用组件，在能力变化后重算选项，清除失效值，不自动提升权限。沿用魔方简历主题，截图里的型号不写入默认配置。

## 验收建议

用虚构简历按 [PRD 验收用例](../plan/AgentResume-PRD.md#acceptance)分别记录每种 Harness 的路径、适配器版本、协商能力和实际结果。重点检验 A11 跨简历隔离、A12 会话恢复、A18 安装与登录、A21 用户 MCP 共存、A22 无工具时拒绝直写、A24 切换模型。能握手、能对话、能通过工具完成写入是三个独立结果。
