(() => {
  'use strict';

  const templates = [
    { id: 'classic', name: '经典模板' },
    { id: 'split', name: '两栏布局' },
    { id: 'minimal', name: '极简模板' },
    { id: 'timeline', name: '时间轴布局' }
  ];

  const samples = [
    {
      name: '林知夏',
      role: '前端开发工程师',
      email: 'linzx@example.com',
      phone: '138 **** 0721',
      city: '杭州',
      summary: '5 年 Web 前端开发经验，专注于在线协作与数据可视化。熟悉 React、TypeScript 和 Node.js，负责过富文本编辑器、跨端组件库和前端性能监控平台的设计与开发。',
      skills: [
        '前端开发：TypeScript、React、Vue 3、Next.js、CSS Modules',
        '工程化：Vite、Webpack、Monorepo、Vitest、Playwright',
        '协作与可视化：ProseMirror、Yjs、Canvas、ECharts'
      ].join('\n'),
      experience: [
        '云帆协作科技｜高级前端开发工程师｜2023.07 – 至今',
        '- 负责在线文档与团队知识库的前端开发，维护网页端和桌面端共用的编辑器内核。',
        '- 将文档按块加载，配合本地缓存和资源预取，把大文档的首屏加载时间从 4.2 秒降至 1.6 秒。',
        '栖岸数据｜前端开发工程师｜2021.07 – 2023.06',
        '- 基于 React 和 ECharts 开发数据看板，抽取 28 个图表及筛选组件，供 6 条业务线复用。',
        '- 为核心交易流程补齐 Playwright 端到端测试，回归时间由半天缩短至 35 分钟。'
      ].join('\n'),
      projects: [
        '协同文档编辑器｜前端负责人｜2024.03 – 至今',
        '- 基于 ProseMirror 实现块编辑、拖拽排序与评论定位，支持 Markdown 双向转换。',
        '- 接入 Yjs 实现多人编辑与离线合并，补充断网重连与编辑冲突测试，支持 50 人同时编辑同一文档。',
        '前端性能监控平台｜核心开发｜2023.08 – 2024.02',
        '- 编写轻量采集 SDK，串联页面性能、接口耗时和异常堆栈，把线上问题的平均定位时间由 2 小时缩短至 15 分钟。'
      ].join('\n'),
      education: '江南理工大学｜计算机科学与技术 · 本科｜2017.09 – 2021.06'
    },
    {
      name: '周予安',
      role: '产品设计师',
      email: 'zhouya@example.com',
      phone: '156 **** 0318',
      city: '上海',
      summary: '6 年数字产品设计经验，主攻企业工具与移动端体验。擅长通过用户访谈和可用性测试找到操作障碍，持续跟踪上线后的用户行为。',
      skills: [
        '产品设计：交互设计、界面设计、信息架构、动效原型',
        '用户研究：深度访谈、可用性测试、用户旅程地图',
        '设计工具：Figma、Sketch、Principle、Illustrator',
        '设计系统：组件库、设计变量、无障碍规范'
      ].join('\n'),
      experience: [
        '叠屿科技｜高级产品设计师｜2023.04 – 至今',
        '- 负责团队项目管理产品的整体体验，和产品、研发共同规划迭代，覆盖网页和移动客户端。',
        '- 访谈 18 家客户，重新设计项目创建和成员邀请流程。新团队首次创建项目的完成率从 64% 提升至 86%。',
        '杉行出行｜产品设计师｜2020.07 – 2023.03',
        '- 负责乘客端行程规划与订单体验。合并路线筛选和价格比较步骤，用户平均决策时间缩短 26%。',
        '- 建立线上反馈分类表，每月跟进投诉量最高的 3 类体验问题。'
      ].join('\n'),
      projects: [
        '浮岛设计系统｜设计负责人｜2024.06 – 至今',
        '- 与前端团队共同定义色彩、间距和字体变量，交付 64 个基础组件，支持明暗主题切换。',
        '- 统一设计稿与代码中的组件命名和状态，编写用例与验收规范，将界面走查耗时减少 40%。',
        '团队工作台改版｜交互设计｜2023.08 – 2024.02',
        '- 根据用户访谈重排待办事项、消息和最近项目的优先级，将高频任务集中到首屏。',
        '- 完成 3 轮原型测试，核心任务的平均操作步骤从 7 步减少到 4 步。'
      ].join('\n'),
      education: '东澜美术学院｜视觉传达设计 · 本科｜2016.09 – 2020.06'
    },
    {
      name: '陈屿',
      role: 'AI 产品经理',
      email: 'chenyu@example.com',
      phone: '186 **** 0517',
      city: '北京',
      summary: '5 年企业软件产品经验，近 3 年负责知识检索和生成式 AI 产品。熟悉企业内部知识的整理、检索与权限管理，擅长把用户反馈转化为可复现的模型评测用例。',
      skills: [
        '产品规划：需求调研、业务流程设计、原型设计、数据分析',
        'AI 应用：RAG、工具调用、提示词设计、模型评测与错误分析',
        '常用工具：Figma、SQL、Python、Jupyter、Metabase'
      ].join('\n'),
      experience: [
        '澄野智能｜AI 产品经理｜2023.09 – 至今',
        '- 负责企业知识助手从概念验证到上线，访谈售后、运营等 5 个部门，确定首批应用场景。',
        '- 与算法团队共建 600 条实测问题集，按答案准确性、引用可靠性和拒答表现跟踪每版变化。',
        '青陆云科技｜产品经理｜2021.07 – 2023.08',
        '- 规划客户服务平台的工单与知识库模块，支持 40 余家企业迁移存量数据并投入使用。'
      ].join('\n'),
      projects: [
        '企业知识助手｜产品负责人｜2024.02 – 至今',
        '- 设计带原文定位的问答界面，将文档权限同步到检索阶段，支持按团队、时间和文件类型筛选。',
        '- 分析用户点踩记录，优化多轮追问与引用方式，试点团队的答案采纳率从 58% 提升至 79%。',
        '智能工单分派｜产品设计｜2023.10 – 2024.01',
        '- 为分类置信度不足的工单保留人工确认入口，试点期间平均分派时间由 6 分钟降至 50 秒。'
      ].join('\n'),
      education: '北川科技大学｜信息管理与信息系统 · 本科｜2017.09 – 2021.06'
    }
  ];

  function blank() {
    return {
      name: '', role: '', email: '', phone: '', city: '', summary: '',
      skills: '', experience: '', projects: '', education: ''
    };
  }

  function example() {
    return {
      name: '示例姓名',
      role: '示例岗位',
      email: 'example@example.com',
      phone: '1XX XXXX XXXX',
      city: '示例城市',
      summary: '示例简介：简述你的工作年限、专注的业务领域，以及与目标岗位相关的代表性成果。',
      skills: '示例技能：列出与目标岗位相关的专业能力。\n示例工具：补充日常使用的工具与应用场景。',
      experience: [
        '示例科技有限公司｜示例职位｜20XX.XX – 至今',
        '- 示例职责：介绍你负责的业务、主要服务的用户和团队分工。',
        '- 示例成果：描述你做过的改进，用前后对比的数据说明效果。'
      ].join('\n'),
      projects: [
        '示例项目｜示例角色｜20XX.XX – 20XX.XX',
        '- 示例背景：说明项目希望解决的问题以及你的具体任务。',
        '- 示例贡献：介绍你采取的行动、遇到的难点和最终结果。'
      ].join('\n'),
      education: '示例大学｜示例专业 · 本科｜20XX.XX – 20XX.XX'
    };
  }

  const sections = {
    summary: ['个人简介', '简述你的工作年限、专业方向和代表性成果'],
    experience: ['工作经历', '填写公司、职位、任职时间和主要工作成果'],
    projects: ['项目经历', '介绍你的项目角色、解决的问题和最终成效'],
    skills: ['专业技能', '列出与目标岗位相关的技能和工具'],
    education: ['教育背景', '填写学校、专业、学历和就读时间']
  };
  const icons = {
    phone: '<path d="M7.8 3H4.9A1.9 1.9 0 0 0 3 5.1 17.8 17.8 0 0 0 18.9 21a1.9 1.9 0 0 0 2.1-1.9v-2.9a2 2 0 0 0-1.6-2l-3.4-.8a2 2 0 0 0-1.9.6l-1.3 1.3a14.5 14.5 0 0 1-4.1-4.1L10 9.9a2 2 0 0 0 .6-1.9l-.8-3.4a2 2 0 0 0-2-1.6Z"/>',
    email: '<rect x="2" y="4.5" width="20" height="15" rx="2.5"/><path d="m3 6 8 6a1.7 1.7 0 0 0 2 0l8-6"/>',
    city: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/>'
  };
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escape = text => text.replace(/[&<>"']/g, ch => escapes[ch]);

  // One line per paragraph. The optional separators stay editable in plain text.
  function paragraph(line, field) {
    if (/^([-*]\s+|•)/.test(line)) {
      return `<div class="pr-bullet">${escape(line.replace(/^[-*•]\s*/, ''))}</div>`;
    }
    if (field === 'skills') {
      const pair = line.match(/^([^：:]{1,16})[：:]\s*(.+)$/);
      if (pair) return `<div class="pr-skill"><strong>${escape(pair[1])}</strong>${escape(pair[2])}</div>`;
    }
    if (['experience', 'projects', 'education'].includes(field)) {
      const parts = line.split(/[｜|]/).map(part => escape(part.trim()));
      if (parts.length === 2 || parts.length === 3) {
        let [title, role, date] = parts;
        if (!date && /^\d{4}/.test(role)) [role, date] = ['', role];
        return `<div class="pr-entry"><strong>${title}</strong>${role ? `<span>${role}</span>` : ''}${date ? `<small>${date}</small>` : ''}</div>`;
      }
    }
    return `<div class="pr-text">${escape(line)}</div>`;
  }

  function html(data, templateId = 'classic') {
    const template = templates.find(t => t.id === templateId)?.id || 'classic';
    const values = blank();
    for (const key of Object.keys(values)) {
      if (typeof data?.[key] === 'string') values[key] = data[key].trim();
    }
    const empty = !Object.values(values).some(Boolean);
    const value = (key, hint) => values[key] ? escape(values[key]) : empty ? hint : '';

    const contacts = [['phone', '联系电话'], ['email', '电子邮箱'], ['city', '所在城市']]
      .filter(([key]) => empty || values[key])
      .map(([key, hint]) => `<span><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>${value(key, hint)}</span>`)
      .join('');
    const identity = `<div class="pr-identity" data-field="name">
      <div class="pr-intro"><div class="pr-name">${value('name', '你的姓名')}</div><div class="pr-role">${value('role', '求职意向')}</div></div>
      <div class="pr-contacts">${contacts}</div>
    </div>`;

    function section(key) {
      if (!empty && !values[key]) return '';
      const [heading, hint] = sections[key];
      const content = empty ? `<div class="pr-hint">${hint}</div>`
        : values[key].split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
          .map(line => paragraph(line, key)).join('');
      return `<div class="pr-section" data-field="${key}"><div class="pr-heading">${heading}</div>${content}</div>`;
    }

    const body = template === 'split'
      ? `<div class="pr-side">${identity}${section('education')}${section('skills')}</div>
         <div class="pr-body">${section('summary')}${section('experience')}${section('projects')}</div>`
      : identity + Object.keys(sections).map(section).join('');
    return `<div class="paper paper--${template}${empty ? ' paper--empty' : ''}" lang="zh-CN">${body}</div>`;
  }

  window.Paper = { templates, samples, blank, example, html };
})();
