# 魔方简历源码调研与桌面端改造

基于 Magic Resume v2.0.13（`857cf2c`）和 [AgentResume PRD v0.5](../plan/AgentResume-PRD.md)。以下为源码核对结果和改造建议，桌面端行为仍需实测。

**优先保留从表单到真实预览的整条链路。** 先让现有工作台打开、修改并重新打开本机一份 `resume.json`，再让 Agent 和手工编辑共用这条保存路径。最容易引起数据丢失的地方是沿用上游的目录同步逻辑。

## 1. 启动与界面

| 位置 | 现有实现 | 桌面端建议 |
| --- | --- | --- |
| 构建与启动 | [Vite 配置](../../vite.config.ts#L29)启用 TanStack Start，只预渲染三个宣传页面。[server.mjs](../../server.mjs#L5)依赖 `dist/client` 和 `dist/server/server.js`，默认可监听所有网卡。 | 先验证打包后的页面能直达、刷新和重启。不要假设直接加载 `dist/client/index.html` 就能运行工作台。若过渡期保留本机 HTTP 服务，限定回环地址，静态资源从安装目录定位。 |
| 入口与模板 | [根路由](../../src/routes/index.tsx#L4)进入语言首页，[应用入口](../../src/routes/app/index.tsx#L3)进入 `/app/dashboard/resumes`。[创建弹窗回调](../../src/app/app/dashboard/resumes/ResumeWorkbench.tsx#L91)先创建，再应用主题。 | 直接进入「我的简历」。复用卡片和弹窗。首页预选模板不落盘，首次发送时合并模板和初始数据，只创建一次、记录一份初始版本。已有有效文件直接打开。 |
| 工作台 | [路由](../../src/routes/app/workbench/$id.tsx#L40)按 ID 激活内存简历。[页面](../../src/app/app/workbench/%5Bid%5D/page.tsx#L395)组合顶栏、栏目、表单和可调宽预览。 | 先按目录关联载入目标文件，再激活视图。保留原编辑器和调整宽度能力，左侧加文件树，右侧加可折叠的会话区。 |
| 分页与反馈 | [预览](../../src/components/preview/index.tsx#L87)测量页数、处理单页缩放，在 `#resume-preview` 暴露 `data-page-count`。[栏目包装组件](../../src/components/templates/shared/SectionWrapper.tsx#L27)已有 `data-resume-section-id`。 | 保存后按变更的栏目 ID 定位。高亮放在导出节点以外，用户滚动即停止跟随。栏目被删或模板缺少定位属性时显示文字摘要。 |

## 2. 保存改造要覆盖全部写入路径

1. **停用桌面端旧同步。** [Zustand](../../src/store/useResumeStore.ts#L129)使用 [localStorage 索引及分档数据](../../src/store/resumePersistence.ts#L3)。[启动钩子](../../src/hooks/useResumeDirectorySync.ts#L8)和[设置页](../../src/app/app/dashboard/settings/page.tsx#L62)另从一个共享目录[扫描所有 JSON](../../src/utils/resumeFileSync.ts#L52)，初筛只检查非空字符串 ID。桌面端只认所选目录根文件，按应用内目录关联区分两份 ID 相同的文件。文件被移动时保留关联并提示重新定位。
2. **集中写入。** [原写入函数](../../src/store/useResumeStore.ts#L216)按标题命名，改名尝试删除旧文件，[删除卡片](../../src/store/useResumeStore.ts#L522)也会删磁盘文件。还需检查新建、复制、导入、撤销和重做。桌面端改名只更新标题，移除卡片只解除关联。后台提交始终使用会话绑定的目录，不能依赖当前选中的卡片。
3. **区分临时状态与内容。** [拖拽](../../src/store/useResumeStore.ts#L726)和[切换栏目](../../src/store/useResumeStore.ts#L784)虽关闭撤销记录，仍经过 [updateResume](../../src/store/useResumeStore.ts#L361) 更新时间并触发延迟写入。把这些交互留在界面状态，避免制造历史版本。用户键入时本地即时预览，保存时只提交实际编辑的部分，防止旧的延迟写入冲掉 Agent 刚更新的其他栏目。
4. **按实际结果反馈。** [顶栏徽标](../../src/components/editor/EditorHeader.tsx#L78)仅检查目录是否配置。桌面端区分保存中、写入失败、已保存及快照异常。现有[撤销栈](../../src/store/resumeHistory.ts#L4)上限 50，[持久化范围](../../src/store/useResumeStore.ts#L999)不含撤销栈。另按 PRD 保留最近 30 个有效完整快照，外部文件变化按内容去重，损坏文件保留原状。

## 3. 把导入拆成三条路径

- **魔方 JSON。** [现有导入](../../src/app/app/dashboard/resumes/ResumeWorkbench.tsx#L140)将输入浅合并到示例数据，缺失字段可能带入虚构经历。依据 [ResumeData](../../src/types/resume.ts#L236)做运行时校验，缺项按空值和样式默认值补齐。保持兼容字段、栏目显隐、富文本和主题，导入副本才重建身份。[富文本规范化](../../src/lib/richText.ts#L105)主要处理换行与样式，外部 HTML 在预览和导出前还需按编辑器允许的格式过滤。
- **PDF 与 Markdown。** `read-document` 可复用 [PDF.js 转页图](../../src/app/app/dashboard/resumes/ResumeWorkbench.tsx#L161)和 [Markdown 解码](../../src/lib/markdown-import.ts#L16)。前者依赖浏览器 Canvas 和打包后的 worker，不能直接粘到 Node 工具进程。沿用[已有大小与页数限制](../../src/config/pdf-import.ts#L12)验证失败提示。[validateResume](../../src/lib/resume-import-schema.ts#L49)校验的是文档提取结果，仅适用于简化输入。[转换函数](../../src/app/app/dashboard/resumes/utils.ts#L69)可复用条目映射，但要让 `import-resume` 继承目标 ID 和主题，避免再次创建简历。
- **对话附件。** 拖入只作素材，对比不写入，局部补充用 `commit-resume`。完整候选数据校验时还要核对条目 ID、栏目与引用关系。[空白模板](../../src/config/initialResumeData.ts#L341)初始只有一个栏目，添加项目时要确保项目能在预览中显示。

## 4. 断网、导出与隐私

| 核查点 | 代码证据和处理建议 |
| --- | --- |
| PDF | [常规导出](../../src/utils/export.ts#L727)将简历 HTML、样式、页边距发给[远程服务](../../src/config/constants.ts#L22)。桌面端优先本机生成，复用[打印](../../src/utils/print.ts#L27)和[导出克隆](../../src/utils/resumeLayout.ts#L121)逻辑，等待字体及图片完成，验证 A4 分页、缩放、背景和末页。 |
| 外部资源 | 打包[分片字体](../../src/utils/fonts.ts#L1)及 `public/fonts/resume/`，验证冷启动中文排版。[校徽搜索](../../src/utils/schoolLogoSearch.ts#L37)、[远程头像](../../src/components/shared/PhotoConfigDrawer.tsx#L156)和 [GitHub 贡献图](../../src/components/shared/GithubContribution.tsx#L72)有联网依赖，失败时仍应能编辑和导出。 |
| 历史凭据 | [GitHub 令牌输入](../../src/components/editor/basic/BasicPanel.tsx#L615)写入 `basic.githubKey`，[JSON 导出](../../src/utils/export.ts#L201)序列化整份数据。旧文件可能含令牌，Agent 可直接读取目录。建议在启用 Agent 前检测并提示，提供在独立目录创建脱敏副本的选项。保留原件，不向日志、工具结果或新快照复制凭据。 |
| 旧 AI | 隐藏[侧栏设置](../../src/app/app/dashboard/client.tsx#L58)、[文档导入的服务商配置](../../src/app/app/dashboard/resumes/ResumeWorkbench.tsx#L420)、[字段润色](../../src/components/editor/Field.tsx#L141)与[语法检查](../../src/components/preview/PreviewDock.tsx#L111)。保留源码，新流程不走旧模型接口。上游 OrcaRouter 是模型服务，与 PRD 参考的 Orca 桌面应用分开处理。 |

## 5. 建议优先回归

- **保住上游体验。** 先跑 `pnpm test:resume-import`、`pnpm test:markdown-import`、`pnpm build`。启动 `pnpm dev` 后跑 `pnpm test:preview` 和 `node --test tests/resume-persistence.browser.mjs`。这些测试覆盖原 Web 实现，另需验证打包后的桌面端。
- **验证文件与会话隔离。** 按 [A04–A06、A10–A16、A19](../plan/AgentResume-PRD.md#acceptance)，在两个独立测试目录放置同 ID 的虚构简历。交错手改和后台提交，切换目录后完成原任务，再改名、移除卡片、损坏文件并恢复，重启后核对两边内容与历史。
- **验证本地可用。** 在没有 Agent、断网且无缓存的 Windows 环境，用含中文、图片、隐藏栏目和跨页条目的样本进行 JSON 往返与 PDF 导出。核对未混入示例、页面无空白尾页、无编辑高亮，导出时无远程简历请求。
