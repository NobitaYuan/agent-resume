# AgentResume 开发指南

## 什么是AgentResume

AgentResume 是基于 Magic Resume（魔方简历）开发的本地优先桌面简历编辑器。用户可以把自己已经在用的 Codex、Claude Code 等 Agent 带进编辑器，直接利用本机素材写简历，边改边看真实排版。优先做好 Windows 体验，兼顾 macOS 和 Linux。

这个项目源于一套实际工作流程。用户把工作述职、项目资料、旧简历和岗位描述放在本机，让 Agent 读取资料、修改 `resume.json`，再手动导入魔方简历查看效果。这个 fork 要省去每轮修改后切换工具、重新导入的步骤，同时保留用户原有的文件组织方式、Agent 能力和手动编辑体验。

**用这个场景判断改动是否符合产品方向。** 用户选择已有简历目录，在右侧说「参考项目复盘，把第二段项目经历缩到三行」。Agent 自行查找素材，只提交对应条目的修改。保存成功后，中间的分页预览立即更新。用户可以继续追问、手动调整、恢复历史版本或直接导出 PDF。

## 先看哪些资料

- [产品需求文档](docs/plan/AgentResume-PRD.md)是首版开发基线。按任务阅读相关章节，区分产品目标与仓库中已经实现的行为。上游 README 和旧 AI 功能描述的是魔方简历原有能力。
- [技术设计](docs/plan/technical-design.md)说明进程、存储和 Agent 接入边界。[开发路线图](docs/plan/roadmap.md)列出阶段成果和验收用例。[Windows 验证记录](docs/research/windows-probe.md)区分已跑通的实验与待实现的产品功能。
- [交互原型](docs/prototype/AgentResume.html)和[试用说明](docs/prototype/README.md)用于理解布局和操作流程。正式界面复用魔方简历的组件与主题。原型中的文件操作、模型列表和 Agent 回复是模拟数据。
- 正式版去掉原型首页侧栏的「打开文件夹」，保留在保存位置选择已有目录的能力。首页和工作台共用[参考 T3 Code 的模型选择弹窗](docs/plan/AgentResume-PRD.md#model-picker)。

## 开发时要保留的产品约定

### 从简历开始

- 首页保留简历卡片、新建、导入和模板选择。用户可直接发送第一条消息，默认在 `~/AgentResume/<简历名称>/` 创建空白简历，也可预选模板或已有目录。无需先创建工作区。
- 工作台左侧切换栏目和素材文件树，中间以真实分页预览为主，右侧提供可收起的 Agent 对话。保留原有表单、富文本、排序、显隐、主题、分页和导出。没有安装 Agent 也能手动编辑、导入导出魔方 JSON、导出 PDF。
- 隐藏上游 AI 服务商配置和旧 AI 操作入口，保留相关源码供参考。新流程使用用户选择的 Agent。

### 一份简历，一个目录，一个正式文件

- 根目录的 `resume.json` 是唯一正式数据源。手动编辑、Agent 提交和外部修改都反映在同一份简历上。保持魔方 JSON 双向兼容，不引入草稿文件或第二份独立演化的数据。
- 目录本身就是素材库。用户自由组织文件，Agent 按原生权限查找、读取和整理。不要强制创建 `materials/`、素材索引或安装个人工作流中的 `resume-gen` Skill。
- 区分[打开、导入和附加文件](docs/plan/AgentResume-PRD.md#import)。新建和首页导入时，保存位置是父目录，始终在其下新建以简历命名的子目录。明确选择「打开已有简历」时沿用原文件，禁止用模板覆盖。拖入对话框只添加素材，用户要求修改时才提交。
- 魔方 JSON 在本地直接导入。PDF、Markdown 交给所选 Agent，保留原件并默认忠实还原原文，用户要求时才优化。不要把示例数据当作真实经历。

### 让用户继续使用自己的 Agent

- 每条会话归属一份简历，工作目录就是该简历目录。多条会话各自维护上下文，共享最新文件。用户可以自由讨论面试、分析岗位或整理素材。切换界面不能改变后台任务的写入目标。
- Codex 直接使用本机 `codex app-server`，Claude Code 和其他兼容 Harness 使用 ACP，追加简历业务指引，保留原生工具、Skills、MCP 和权限机制。跨平台发现、安装登录、会话恢复与切换优先查阅 [T3 Code 和 Orca 源码索引](docs/plan/AgentResume-PRD.md#harness)。
- 随会话挂载[内置 MCP 服务](docs/plan/AgentResume-PRD.md#tools)。`read-document` 读取 PDF 或 Markdown，`import-resume` 导入整份文档内容，`commit-resume` 提交全文或局部修改。Agent 可直接读取正式文件，写入工具只操作会话绑定的简历。工具不可用时说明限制，不绕过校验直接覆盖文件。

### 保存、预览与恢复

- [保存流程](docs/plan/AgentResume-PRD.md#save)校验完整简历，成功写入后记录快照并立即刷新预览，无需等待整轮回复结束。短暂高亮改动栏目，用户主动滚动后停止跟随。失败时保留最近有效内容，不报告保存成功。
- 允许用户与多个 Agent 同时编辑。首版不加编辑锁、逐次审批或复杂冲突合并。按保存顺序生效，每份简历默认保留最近 30 个有效的完整 JSON 快照。
- 监听外部文件变化。遇到损坏文件保留现场，提供修复或恢复入口。会话记录、目录关联和历史快照放在应用数据目录。恢复简历不回滚素材。

## 代码入口与验证

| 任务                     | 优先查看                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 首页、新建与导入         | `src/app/app/dashboard/resumes/`、`src/config/initialResumeData.ts`                                                        |
| 工作台、编辑与预览       | `src/app/app/workbench/[id]/page.tsx`、`src/components/editor/`、`src/components/preview/`                                 |
| 数据结构、状态与文件同步 | `src/types/resume.ts`、`src/store/useResumeStore.ts`、`src/utils/resumeFileSync.ts`、`src/hooks/useResumeDirectorySync.ts` |

上游使用浏览器存储，并可将多份简历按标题同步到同一目录。修改存储逻辑时，特别检查改标题、移除卡片、打开已有目录和导入副本，避免误删原件或跨简历写入。

- 使用 pnpm。按改动范围运行 `pnpm test:resume-import`、`pnpm test:markdown-import` 或 `pnpm build`。预览回归测试需先启动 `pnpm dev`，再运行 `pnpm test:preview`。其他脚本见 [package.json](package.json)。
- 每次完成功能开发、更新或修复后，主动打开包含本次改动的最新桌面版窗口，核实运行路径并留给用户手动验证。
- 按 [PRD 第 11 节](docs/plan/AgentResume-PRD.md#acceptance)选择相关验收用例。用虚构资料和独立测试目录验证真实读写、Agent 提交、预览、恢复及重启后重新打开。不要把个人简历、素材、凭据或完整对话写进测试样例和诊断日志。
- 汇报时区分原型演示、自动化测试和真实桌面端验证，明确尚未实测的平台或 Agent。
