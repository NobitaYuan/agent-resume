# P1 桌面入口与 Windows 验证

本文记录 P1 当时的存储与测试行为。当前版本的目录关联、旧数据迁移及历史恢复见 [P2 本机简历文件与历史](desktop-p2.md)。

基线为 `aa7712d` 之后的 P1 工作区代码。验证环境为 Windows x64 26300、Node.js 22.22.0、pnpm 10.3.0、Electron 45.5.0 和 electron-builder 26.18.0。未签名解包版只供本地开发验证。

## 如何运行

在仓库根目录用 pnpm 安装锁定依赖。首次使用 Electron 时需要本机缓存或下载匹配平台的二进制文件。

| 命令 | 作用 |
| --- | --- |
| `pnpm desktop:dev` | 编译主进程和 preload，启动回环地址上的 Vite 与 Electron。修改主进程或 preload 后重启此命令。 |
| `pnpm desktop:build` | 编译桌面 TypeScript，生成独立的 `build/renderer/client/_shell.html` 和客户端资源。 |
| `pnpm desktop:start` | 直接运行上一步的产物，首屏为「我的简历」。 |
| `pnpm test:desktop` | 构建后运行[资源和路径检查](../../tests/desktop.test.mjs)及[真实窗口回归](../../tests/desktop.e2e.mjs)。 |
| `pnpm desktop:pack` | 重新构建并打包。Windows x64 下双击 `build/release/win-unpacked/AgentResume.exe`，移动时保留整个目录。 |

在 PowerShell 中验证解包版。运行前关闭正在使用同一输出目录的旧版本。

```powershell
pnpm desktop:pack
$env:AGENTRESUME_TEST_EXE = (Resolve-Path 'build/release/win-unpacked/AgentResume.exe').Path
try { pnpm test:desktop } finally { Remove-Item Env:AGENTRESUME_TEST_EXE }
```

开发模式使用 Vite 地址，生产模式使用 `agentresume://local`。两者按来源隔离存储，不共享简历卡片。P1 沿用编辑器的本地存储，导入 JSON 创建独立副本。请用导出 JSON 备份测试数据。不要导入含个人令牌的文件，旧字段会保留在本机数据和导出的 JSON 中。桌面端已关闭 GitHub 贡献图请求。

## 验证结果

测试在临时用户数据目录中启动真实 Electron，使用虚构简历。Playwright 操作编辑器，自动指定导入文件和导出位置，退出后清理临时目录。未人工操作系统文件对话框。

| 范围 | 结果 |
| --- | --- |
| 开发与离线启动 | Vite 开发模式下新建、编辑、导出 PDF 通过。生产构建和 Windows 解包版均从「我的简历」启动，切换中英文后刷新保留选择，工作台刷新和退出重启后可继续编辑。 |
| A01 部分 | 空白和两栏模板新建均通过，模板只带入布局，不写入示例经历。旧 AI 入口隐藏。打包版子进程的 PATH 仅含 Windows System32，验证过程未调用 Agent。 |
| A06 部分 | 无关 JSON 被拒绝。原生 JSON 导入后再导出，隐藏栏目、富文本、项目列表和自定义字段检查通过。重启后核对手改姓名及简历标题。未用独立安装的上游版本回读。 |
| 本机打印 | 中文单页、双页列表与带图 64 条列表分别导出 1、2、3 页 A4，与预览一致。自动缩放后的页数和末项内容也通过校验。用 PDF.js 检查文字、页边距、嵌入字体、图片及空白页。常规 PDF 的打印窗口使用独立会话，不加载页面脚本或远程资源。 |
| 上游回归 | `pnpm build` 通过。原有 TypeScript 测试 167 项通过、4 项跳过。Chromium 预览与 PDF 回归 24 项通过，持久化回归 2 项通过。桌面 TypeScript 编译通过。全仓类型检查与基线均为 40 条相同诊断。 |

P1 将 TanStack Start 的 SPA 入口与静态资源一起打包。预渲染时插件会重新加载配置且丢失命令行模式，因此使用[独立配置入口](../../vite.desktop.config.ts)。自动化会核对入口引用的脚本和样式都存在于同一次构建中。解包版不需要启动 Web 服务或引用仓库内的 Node 依赖。

## 待验证

- 仍需在未安装开发环境或 Harness 的独立 Windows 账户复测。未验证 macOS、Linux、安装、升级与签名。
- 预览按内容连续高度计算页数，极端富文本样式可能改变打印分页。渲染端单独测试中，单个段落的顶部内边距超过整页时出现预览 2 页、打印 3 页的差异。
- P2 再接入正式目录、完整校验、外部修改及恢复历史。P1 未接入对话和 Agent，P0 的 [ACP 与 MCP 记录](windows-probe.md)仍属独立技术验证。
