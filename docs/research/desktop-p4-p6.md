# 桌面端工作台、首页导入与恢复验证

本轮基于 `8d561aa` 后的工作树。Windows x64，Node.js 22.22.0，pnpm 10.3.0，Electron 45.5.0。测试使用独立的临时主目录、应用数据目录和虚构资料。打包目标为未签名的本机解包版，生成路径见下文。阶段验收范围以 [PRD 第 11 节](../plan/AgentResume-PRD.md#acceptance) 为准。

## 手动检查路径

1. 在「我的简历」输入面试问题，拖入一份虚构岗位说明。选模板和本次保存位置，发消息前应看不到新目录。模板默认只带样式。勾选「带示例内容」才写入标明示例的姓名、公司、项目和学校。另开一次文档导入时，正式文件从空白正文开始。
2. 发送后在工作台左侧切到「素材文件」，展开子目录，再从系统文件管理器加一个文件。在对话中输入 `@` 搜索并选择。删除输入框中的附件引用后，磁盘文件应仍在。工作台拖入另一个 `resume.json` 仅添加参考副本，正式文件不变。
3. 先要求对比材料，再要求只改一段项目经历。检查第一次没有保存，第二次以实际保存回执为准。预览应在回答结束前更新并短暂高亮。用户滚动后停止跟随，导出的 PDF 中不出现反馈样式。
4. 新建另一条对话，分别输入草稿，来回切换。切换 Agent 时保留本地历史，只交接可用的近期问答。导入外部 Codex 会话前检查原目录与目标目录，继续对话时核对写入目标。来源会话与原有授权保持独立。
5. 从首页导入 PDF、Markdown 文件或粘贴正文。每次导入应建立独立简历并保留原件。要求模型逐页核对原文，比较日期、数值、链接和各项目的归属，避免把阅读完成当作保存完成。扫描页可请求图片，识别效果取决于所选模型。
6. 连接过程中停止，再重新打开对话。未派发的请求可恢复到输入框，附件和显式首发设置应保留。已开始执行的请求中断后要检查输出和历史，应用不自动重发。

## 自动化覆盖

最终 Windows 解包版完整回归 185 项全部通过，其中有 16 项桌面场景和 169 项离线测试。扫描页用例覆盖工具向模拟 ACP 端传递实际图片。此外，13 项原生 JSON 导入测试、8 项 Markdown 导入测试全部通过，桌面编译和 Web 生产构建通过。

开发版隐藏窗口首轮通过 183 项。三次重启的目录恢复用例超时，另有迁移用例在历史菜单完成交互前发出 Esc。调整前者的总时限，在后者等待上一个弹窗关闭和菜单项就绪，两项均已单独复测通过。保留原有文件、历史和界面断言。

根目录独立执行 TypeScript 全量检查仍有遗留错误。用相同依赖、编译参数和 Git 基线文件对照，基线有 40 条，工作树有 39 条，未新增诊断。涉及旧 Next.js 入口、浏览器文件 API 和部分上游组件。桌面主进程使用单独的严格编译配置。

| 用例 | 本轮验证的行为 | 边界 |
| --- | --- | --- |
| A01、A04–A06、A23 | 手动编辑、不同目录身份、移动重定位、默认位置、重名选择、复制和本机 PDF 导出。用临时目录模拟桌面，核对父目录及原件 | 回收站和系统对话框用测试替身记录目标，干净系统与真实回收仍需复核 |
| A02–A03、A24 | 首发时才建子目录、显式沿用已有简历、模板示例开关、选模时禁止误发、只读权限跨模型保留、不兼容时阻止切换、失败后原地重试 | 首页和工作台的交互测试使用模拟 Agent 接口，未测实际账户的模型可用性 |
| A07–A09、A19 | 三种文档来源、同名附件保护、UTF-8 与文件大小限制、中文 PDF 分页、越界路径、损坏文档、扫描页图像传递、无效导入拒绝和历史恢复 | 通过像素与 JPEG 内容验证页图，未做模型识别、保真度或密码保护文件的实机验收 |
| A10–A14 | 多线程与手动保存、切换目标、恢复失败、增量交接、按 ID 提交、保存回执和预览跟随。测试中主动滚动后不再抢回视口 | 使用真实本地文件和数据库、模拟协议端。P3 的真实编辑结果见 [P3 记录](desktop-p3.md) |
| A15–A16 | 有效版本保留、损坏恢复、首次创建失败后按原名重试、临时写入与同步失败、替换前后独立进程退出、重启后核对文件与历史 | 磁盘满、只读和占用通过定点注入错误模拟。未填满真实磁盘，未改系统权限 |
| A17–A18 | 目录监听、嵌套素材、附件移动、检测、真实 CLI 的未登录提示、停止、退出时收尾模型探测和历史读取。验证模拟进程拒绝正常退出时的回收 | 干净系统安装、交互登录、断网、不同终端环境仍需验证 |
| A20–A22 | 显式选择和只读分页获取 Codex 历史，目标校验、去重、三项内置工具、不可用与迟到请求处理 | 在线程列表和协议测试中使用本地测试端。外部会话导入目前仅提供 Codex 入口。第三方 MCP 和 Skills 仍需真实配置复核 |

## 重跑与定位

在仓库根目录用 PowerShell 运行。桌面测试通过 `*.test.mjs` 和 `*.e2e.mjs` 收集，不包括需要登录的真实模型脚本。

```powershell
pnpm desktop:build
node scripts/package-desktop.mjs --preview=p6-verified
$env:AGENTRESUME_TEST_EXE = (Resolve-Path 'build/release-p6-verified/win-unpacked/AgentResume.exe').Path
pnpm desktop:verify
pnpm test:desktop
pnpm test:resume-import
pnpm test:markdown-import
pnpm build
```

- [材料读写](../../tests/desktop-materials.test.mjs)、[工作台附件](../../tests/desktop-materials.e2e.mjs)、[多会话附件与停止](../../tests/desktop-agent-attachments.test.mjs)、[栏目反馈](../../tests/desktop-preview-feedback.e2e.mjs)。
- [首发、权限与模板](../../tests/desktop-first-turn.e2e.mjs)、[导入入口](../../tests/desktop-import-ui.e2e.mjs)、[外部会话](../../tests/desktop-external-chats.test.mjs)、[会话迁移](../../tests/desktop-agent-history.test.mjs)。
- [文档读取](../../tests/desktop-document-reader.e2e.mjs)、[工具传输与保存](../../tests/desktop-agent-documents.test.mjs)、[整份导入映射](../../tests/desktop-agent-import.test.mjs)、[文件恢复](../../tests/desktop-recovery.test.mjs)、[进程退出](../../tests/desktop-agent-shutdown.test.mjs)。

## 本机 Agent 单独验证

在 Windows 使用本机 Codex 0.172.0 和 Claude Code 2.1.353 单独运行以下检查，均通过。第一条使用临时的空配置目录和新版随包的 Claude 适配器，通过首页使用的模型查询逻辑确认两款 Agent 都提示相应的登录命令。第二条让原生 Codex App Server 在只读模式读取一份随机生成的临时文件，逐字核对结果。两项都没有发送对话消息，也不验证模型回答质量。

```powershell
node --test tests/desktop-agent-signed-out.mjs
node tests/desktop-codex-command.mjs
```

## 版本核对和升级演练

用 `pnpm desktop:verify` 只读比对指定的解包版与本次本机构建。可用环境变量或传入可执行文件路径。检查器使用开发依赖中的 Electron 读取 ASAR，不执行被检查的程序。每次构建后再核对，避免误用之前的预览目录。

本轮 `p6-verified` 的主进程、preload、MCP、客户端入口与资源、PDF.js、Claude 适配器和随包声明共 469 个文件逐字节一致。选用旧的 `p3-history-view` 时检查器返回失败并列出差异。这项检查不验证签名，也不判断源码是否还有尚未构建的改动。

在已设置新版路径的终端指定可信的旧包，再执行独立的[升级演练](../../tests/desktop-upgrade.mjs)。

```powershell
$env:AGENTRESUME_OLD_EXE = (Resolve-Path 'build/release-p3-history-view/win-unpacked/AgentResume.exe').Path
pnpm test:desktop-upgrade
```

该演练已在两个真实 Windows 解包版之间通过。先在中文临时路径用旧包创建一份虚构简历、两个版本、两条会话、本地素材和模拟的原生会话标识。旧包退出后单独备份 SQLite。新版打开同一测试库，记录一条带附件的未发送消息，重启核对。最后用升级前的数据库备份在另一个测试配置目录启动旧包。每次都对照原有会话、版本、正式文件字节和素材内容。回退使用升级前的备份，无法带回升级后才新增的会话内容，不建议直接用旧程序读写新版数据库。

## 分发前的资源清单

桌面构建从 Vite 客户端输出收集依赖，打包到 `resources/client-licenses.json`。本次共 261 个包和版本组合，均有许可标识，220 项带原文。余下 41 项包含 38 个 Radix UI 包以及 `@lobehub/icons-static-svg`、`react-remove-scroll-bar`、`react-resizable-panels`。核对时按实际版本追溯原文。这份清单不涵盖独立复制的静态文件、适配器和 Electron，不能单独作为分发依据。

```powershell
$resources = Join-Path (Split-Path -Parent $env:AGENTRESUME_TEST_EXE) 'resources'
Get-Content -Raw -Encoding utf8 (Join-Path $resources 'client-licenses.json') |
  ConvertFrom-Json | Where-Object { -not $_.text -or -not $_.identifier } |
  Select-Object name, version, identifier
```

| 资源 | 本次构建 | 后续核对 |
| --- | --- | --- |
| Magic Resume、模板和静态图 | 仓库 `LICENSE` 随包放在 `resources/LICENSE`。中英模板快照各 18 个文件。[上游说明](../../public/landing/SOURCES.txt)记录了部分图片和首页字体来源 | 核对图标、头像、模板预览和截图来源 |
| Electron 与打包工具 | Electron 45.5.0，electron-builder 26.18.0。Windows 程序目录有 `LICENSE.electron.txt` 和 `LICENSES.chromium.html` | 核对安装后的声明文件以及未签名、签名产物的差异 |
| 客户端 | React 18.3.1、TanStack React Start 1.160.2、Tiptap React 3.21.0、Streamdown 2.3.0、Lucide React 0.379.0 | 逐项确认客户端实际打包内容及传递依赖声明 |
| 文档读取 | PDF.js 5.4.624，`resources/pdfjs` 含 worker、CMaps、标准字体和声明 | 分别验证文字层、页图及离线字体 |
| Agent | Codex 使用用户本机程序。Claude ACP 0.120.1 随包分发，`resources/adapters/LICENSES.txt` 记录其依赖 | 已有声明中包括 ACP SDK 2.16.0、Claude Agent SDK 0.3.355、Zod 4.6.7 和 diff 9.0.0。适配器内部依赖与应用接入方式分别记录 |
| 字体 | 60 个简历字体子集、3 个首页字体子集。界面含 Newsreader、`newsreader-sources.json` 和 `OFL-Newsreader.txt` | 逐套核对阿里巴巴普惠体、MiSans、Noto Sans SC 和思源宋体的来源、子集生成方式和随包声明 |

## 数据兼容与待测范围

- 旧会话表在原 SQLite 库中增量添加附件和未派发参数字段，并增加导入来源表。迁移测试检查原生会话 ID、当前对话、时间线、既有快照和外键。旧版运行期间不要让另一版本同时写同一份应用数据。
- 参考本地 T3 Code `c9992461` 和 Orca `fd450c0c` 的历史导入与目录处理。两份检出均为 2026-12-29 的提交，本轮网络更新未成功。
- Windows 本机测试不覆盖 macOS、Linux、安装签名和自动更新。真实模型、新安装账户和分发前检查见[路线图](../plan/roadmap.md)。
