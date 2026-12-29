# Windows 技术验证记录

基于 AgentResume `64234b1`（上游 Magic Resume `857cf2c`）和同目录所述验证脚本。操作系统为 Windows x64，构建号 26300。使用 Node.js 22.22.0、pnpm 10.3.0 和 Electron 45.5.0。以下是开发机实测结果，安装包、macOS 和 Linux 均未验收。

## 验证结论

两款本机 Agent 都能通过各自的 ACP 适配器读取虚构文件、调用 MCP 工具修改一个项目，并在新进程中回放原会话的用户消息。随后由隐藏的 Electron 窗口打开已保存结果，使用真实工作台渲染，并在本机生成含新文字的一页 A4 PDF。

**本次验证分两段执行。** 工具先保存文件，Electron 再读取文件并用临时浏览器存储把它送进上游编辑器。还没有运行中的编辑器订阅保存事件，也没有正式的文件监听、快照数据库、聊天面板或安装程序。复现机制见[主验证程序](../../scripts/probes/agentresume.mjs)、[MCP 工具进程](../../scripts/probes/agentresume-mcp.mjs)和 [Electron 窗口](../../scripts/probes/desktop.cjs)。

### 1. 上游回归

| 验证项 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile --ignore-scripts` | 按现有锁文件安装，未修改依赖清单和锁文件 |
| `pnpm test:ai` | 171 项，167 通过、4 跳过、0 失败。未提供真实 OrcaRouter 测试密钥 |
| `pnpm test:resume-import`、`pnpm test:markdown-import` | 单独复跑分别为 13/13 和 8/8，已包含在上面的总数中 |
| `pnpm build` | 客户端、服务端和三个预渲染页面构建通过 |
| `node --test tests/resume-persistence.browser.mjs` | 2 通过。验证浏览器存储迁移和重新加载 |
| `node --test tests/preview.browser.mjs` | 24 通过。覆盖缩放、列表、分页和打印等，使用仓库已有 Playwright 测试 |

浏览器测试运行在本机 Vite 服务和 Chromium 独立上下文中。复测时先运行 `pnpm dev`，另开终端执行上述两条浏览器命令。测试内模拟的远程 PDF 请求与下方 Electron 本地打印实验相互独立。

### 2. ACP 与内置 MCP

| 验证项 | Codex | Claude Code |
| --- | --- | --- |
| 本机可执行文件版本 | 0.172.0 | 2.1.353 |
| 适配器 | [@agentclientprotocol/codex-acp](https://github.com/agentclientprotocol/codex-acp) 2.18.0 | [@agentclientprotocol/claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp) 0.120.1 |
| 运行时指定原生程序 | `CODEX_PATH` 指向实际的 `codex.exe` | `CLAUDE_CODE_EXECUTABLE` 指向 `claude.exe` |
| ACP 版本与能力 | v1，声明 `systemPrompt`、`loadSession` | v1，声明 `systemPrompt`、`loadSession` |
| 会话返回的参数 ID | `model`、`reasoning_effort`、`fast-mode`、`mode`、`collaboration_mode` | `model`、`effort`、`fast`、`ultracode`、`mode` |
| 提交结果 | 成功轮次各接受一次写入 | 成功轮次各接受一次写入，收到预期工具的单次权限请求 |
| 新进程 `session/load` | 回放了包含本轮素材名的用户消息 | 回放了包含本轮素材名的用户消息 |
| 读取落盘文件后本机打印 | 一页 A4，包含第二个项目的新描述 | 一页 A4，包含第二个项目的新描述 |

两款适配器的旧 `@zed-industries` 包在本次安装时均返回弃用提示。上表使用新的命名空间。测试显式传入 CLI 路径，**未覆盖自动发现、全新登录、未登录、切换账号或模型、现有 MCP 共存和原生权限拦截**。支持追加系统提示词只表明适配器声明并接受该字段，不能证明模型在所有情况下都会遵循。原生回放只校验了一条用户消息，尚未验证回放去重、恢复后再次编辑或跨 Harness 移交。

### 3. 如何判断实际写入成功

1. 每次在临时目录创建带中文和空格的独立目录。使用上游空白结构，加入两个有随机 ID 的虚构项目。另写一份 `review.md`，内容包含新生成的随机短码。用户消息不提供 ID 或短码。
2. [ACP 新会话](https://agentclientprotocol.com/protocol/v1/session-setup)传入该目录和 [stdio MCP](https://modelcontextprotocol.io/specification/latest/basic/transports) 服务。仅当适配器声明支持时追加业务指引。工具输入仅允许 `projectId`、`description`。脚本只给本次匹配的工具请求一次权限，不接受其余审批。
3. MCP 子进程把参数发到本次单独生成的本地管道。宿主按预期的条目 ID 和精确文本校验，写临时文件再替换当前 `resume.json`。读回后深比较整份结果，确认第一项、样式、其他字段和素材均保持原样。内容来自测试预期之外的请求不会写入。
4. 不调用模型的离线测试还会主动传入越界目标参数、错误项目 ID、错误类型和重复提交，逐项核对拒绝结果。这个窄测试只证明传输和写入机制可用，**不等于完整的生产校验器**。
5. 如启用回放验证，等原进程退出后再新建适配器进程，向同一原生会话发送 `session/load`，只检查回放，不追加第二次模型任务。

### 4. 桌面加载与本地 PDF

隐藏窗口启用上下文隔离和沙箱，关闭页面 Node 集成。使用 `agentresume://local` 加载构建后的资源，工作台页面请求直接交给 TanStack 的 `fetch` 入口，不对外监听端口。测试窗口拦截 HTTP(S)，两次最终实测均记录到 0 次此类页面请求。此数字仅针对合成样本的渲染窗口，Agent 调用模型仍可能联网。

在真实 `#resume-preview` 找到随机短码后，取该节点的副本单独打印。用 PDF.js 检查页数、纸张尺寸和新描述。尚需覆盖多页、完整模板、头像、复杂富文本、字体分片、缩放、孤行、打印辅助线和冷启动。测试中的 DOM 替换仅用于隐藏的验证窗口，正式实现应复用现有导出克隆逻辑。

### 5. 发现的问题

- 第一次离线提交成功后，Windows 因子进程仍占用工作目录而报 `EBUSY`。现在先结束 stdin、等待子进程退出，再清理当前测试创建的目录。复测通过。
- Codex 首次真实提交成功。增加回放与 PDF 检查后，一轮在 `session/prompt` 超过 90 秒，未进入恢复步骤。测试程序将单轮上限调至 180 秒，超时会发出取消请求，重试耗时 46.497 秒并通过后续检查。原因未定位，这些数字不能当作稳定性或性能指标。产品需分开呈现启动、等待模型、工具调用、落盘与完成状态。

## 如何复现

从仓库根目录运行。默认测试不联网、不读取个人简历、不使用任何模型，也不需要安装下面的可选工具。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
node --import tsx scripts/probes/agentresume.mjs
```

**可选的本机桌面验证。** 以下 PowerShell 命令将验证依赖装在全新的临时目录。测试完毕前保留此终端。项目依赖只由 pnpm 管理。

```powershell
pnpm build
$tools = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("ar-probe-" + [guid]::NewGuid()))
$desktop = Join-Path $tools.FullName 'desktop'
npm install --prefix $desktop --ignore-scripts --no-save --package-lock=false electron@45.5.0
node (Join-Path $desktop 'node_modules/electron/install.js')
$env:AGENTRESUME_PROBE_ELECTRON = Join-Path $desktop 'node_modules/electron/dist/electron.exe'
node --import tsx scripts/probes/agentresume.mjs
```

**可选的真实 Agent 验证。** 复用本机登录。使用 `--live` 会将虚构测试任务交给选定的 Agent，可能消耗模型额度，并在各自的原生历史中留下测试会话。使用 `--session` 只检查握手与建会话，不发送任务。正式验证应选用自己信任的程序及账号配置。探针不会清理原生历史或修改用户的全局设置。

```powershell
$adapters = Join-Path $tools.FullName 'adapters'
npm install --prefix $adapters --ignore-scripts --no-save --package-lock=false @agentclientprotocol/codex-acp@2.18.0 @agentclientprotocol/claude-agent-acp@0.120.1
$packages = Join-Path $adapters 'node_modules/@agentclientprotocol'
$env:AGENTRESUME_PROBE_RELOAD = '1'

# 本次 Windows 机器使用 npm 全局安装的 Codex x64。其他安装方式应换成实际 exe 路径。
$codex = Join-Path (npm root -g) '@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
$claude = (Get-Command claude.exe).Source
node --import tsx scripts/probes/agentresume.mjs --live codex (Join-Path $packages 'codex-acp/dist/index.js') $codex
node --import tsx scripts/probes/agentresume.mjs --live claude (Join-Path $packages 'claude-agent-acp/dist/index.js') $claude
```

程序会清理自己生成的虚构简历、打印文件和临时窗口配置。另装的可选工具留在临时目录，可复用。新开 PowerShell 终端即可回到默认的纯离线测试。
