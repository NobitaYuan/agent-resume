(() => {
  'use strict';

  const keys = ['name', 'role', 'email', 'phone', 'city', 'summary', 'skills', 'experience', 'projects', 'education'];
  const fields = source => Object.fromEntries(keys.map(k => [k, String(source[k] ?? '')]));
  const templateId = id => ['classic', 'split', 'minimal', 'timeline'].includes(id) ? id : 'classic';
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const format = 'AgentResume Demo v1';

  // Only the ten editable plain-text fields round-trip in this prototype.
  function toJSON(data, template, title) {
    return { format, title: String(title ?? ''), template: templateId(template), ...fields(data) };
  }

  function string(value, path) {
    if (value == null) return '';
    if (typeof value === 'number') return String(value);
    if (typeof value !== 'string') throw new Error('请检查 ' + path + '，此处应为文本。');
    return value;
  }

  // Never parse imported HTML into a DOM, even a detached one. Treat the result as text.
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', ndash: '–', mdash: '—' };
  function plain(html, bullets = false) {
    return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<li\b[^>]*>\s*(?:<p\b[^>]*>)?/gi, bullets ? '\n- ' : '\n')
      .replace(/<\s*\/?(?:p|br|div|li|ul|ol|h[1-6]|tr|blockquote)\b[^>]*>/gi, '\n')
      .replace(/<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:\s[^>]*)?\/?>/gi, '')
      .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (raw, code) => {
        if (code[0] !== '#') return Object.hasOwn(entities, code.toLowerCase()) ? entities[code.toLowerCase()] : raw;
        const point = Number(code.slice(1).replace(/^x/i, '0x'));
        return point <= 0x10ffff ? String.fromCodePoint(point) : raw;
      })
      .split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('\n');
  }

  function section(source, key, columns, body) {
    const entries = source[key];
    if (!Array.isArray(entries)) return string(entries, key);
    return entries.map((entry, index) => {
      const path = key + '[' + index + ']';
      if (!record(entry)) throw new Error('请检查 ' + path + '，每条经历都应为对象。');
      const get = field => string(entry[field], path + '.' + field);
      const dates = get('date') || [get('startDate'), get('endDate')].filter(Boolean).join(' – ');
      const [title, ...meta] = columns.map(get);
      const header = [title, meta.filter(Boolean).join(' · '), dates].filter(Boolean).join('｜');
      return [header, plain(get(body), true), get('link')].filter(Boolean).join('\n');
    }).filter(Boolean).join('\n\n');
  }

  function fromJSON(text) {
    let root;
    try { root = JSON.parse(text); }
    catch { throw new Error('JSON 格式有误，请检查引号、逗号和括号。'); }
    if (!record(root)) throw new Error('简历 JSON 的最外层应为对象。');
    const src = root.data ?? root;
    if (!record(src)) throw new Error('请检查 data，简历内容应为对象。');
    if ('basic' in src && !record(src.basic)) throw new Error('请检查 basic，基本信息应为对象。');
    const basic = src.basic ?? {};
    const aliases = { name: 'name', role: 'title', email: 'email', phone: 'phone', city: 'location' };
    if (!Object.values(aliases).some(k => k in basic) &&
        ![...keys, 'skillContent', 'selfEvaluationContent'].some(k => k in src)) {
      throw new Error('未识别到简历字段，请选择魔方简历或 AgentResume 演示 JSON。');
    }
    const data = fields({});
    for (const [key, alias] of Object.entries(aliases)) {
      data[key] = alias in basic ? string(basic[alias], 'basic.' + alias) : string(src[key], key);
    }
    data.summary = 'selfEvaluationContent' in src ? plain(string(src.selfEvaluationContent, 'selfEvaluationContent')) : string(src.summary, 'summary');
    data.skills = 'skillContent' in src ? plain(string(src.skillContent, 'skillContent')) : string(src.skills, 'skills');
    data.experience = section(src, 'experience', ['company', 'position'], 'details');
    data.projects = section(src, 'projects', ['name', 'role'], 'description');
    data.education = section(src, 'education', ['school', 'major', 'degree', 'gpa'], 'description');
    return { data, template: templateId(root.template ?? root.templateId), title: string(root.title, 'title') };
  }

  const sections = [
    ['basic', /^(?:个人简历|简历|个人信息|基本信息|联系方式|个人资料|resume)$/i],
    ['summary', /^(?:个人简介|简介|自我介绍|自我评价|个人总结|个人优势|职业概述|关于我|summary|profile)$/i],
    ['skills', /^(?:技术栈|技术能力|专业能力|(?:专业|个人|核心|技术|职业)?技能(?:清单|特长)?|skills)$/i],
    ['experience', /^(?:(?:工作|职业|任职|实习)(?:经历|经验|履历)|工作|experience|work experience)$/i],
    ['projects', /^(?:(?:主要|代表|重点)?项目(?:经历|经验|实践|介绍)?|projects?)$/i],
    ['education', /^(?:教育(?:背景|经历|情况)?|学历|education)$/i]
  ];
  const labels = { 姓名: 'name', 名字: 'name', 求职意向: 'role', 期望岗位: 'role', 目标岗位: 'role', 岗位: 'role', 职位: 'role', 职务: 'role', 任职: 'role', 职业: 'role', 手机: 'phone', 手机号: 'phone', 电话: 'phone', 联系电话: 'phone', 邮箱: 'email', 电子邮箱: 'email', email: 'email', 城市: 'city', 所在地: 'city', 所在城市: 'city', 现居地: 'city', 地址: 'city' };
  const separator = new RegExp('[|｜·]+|[，,；;\\s]+(?=(?:' + Object.keys(labels).join('|') + ')\\s*[:：])', 'i');

  function fromMarkdown(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Markdown 内容为空，请选择有文字的简历。');
    const data = fields({});
    let current = 'basic', level = 0, pending = '';
    const append = (key, line) => {
      if (line) data[key] += (data[key] ? '\n' : '') + line;
    };
    for (const raw of text.split(/\r\n?|\n/)) {
      const hashes = raw.trim().match(/^#{1,6}/)?.[0].length || 0;
      const line = raw.trim().replace(/^#{1,6}\s*|^[-*+]\s+/, '').replace(/\*\*|__|\x60/g, '')
        .replace(/\[([^\]]+)\]\((?:mailto:|tel:)([^)]+)\)/gi, '$2').trim();
      if (!line || /^(?:-{3,}|={3,}|\*{3,})$/.test(line)) continue;
      const [label, content = ''] = line.split(/[:：](.*)/s);
      const key = sections.find(([, re]) => re.test(label.trim()))?.[0];
      if (key) {
        current = key;
        level = hashes;
        pending = '';
        if (content.trim()) append(key === 'basic' ? 'summary' : key, content.trim());
        continue;
      }
      if (hashes && hashes <= level && current !== 'basic') current = 'summary';
      if (current !== 'basic') {
        const bullet = /^\s*[-*+]\s+/.test(raw) && ['experience', 'projects', 'education'].includes(current);
        append(current, bullet ? '- ' + line : line);
        continue;
      }
      for (const piece of line.split(separator).map(s => s.trim()).filter(Boolean)) {
        const [field, value = ''] = piece.split(/[:：](.*)/s);
        const name = field.trim().toLowerCase();
        if (Object.hasOwn(labels, name)) {
          pending = labels[name];
          if (!value.trim()) continue;
          append(pending, value.trim());
          pending = '';
        } else if (pending) {
          append(pending, piece);
          pending = '';
        } else {
          let rest = piece.replace(/[^\s<>，,；;@]{1,64}@[^\s<>，,；;@]+/g, email => { append('email', email); return ''; })
            .replace(/(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}/g, phone => { append('phone', phone); return ''; })
            .replace(/^[<>\s,，;；]+|[<>\s,，;；]+$/g, '');
          if (!rest) continue;
          const heading = rest.match(/^([\u3400-\u9fff]{2,4})(?:\s*[-—–/]\s*|\s+)(.+)$/);
          if (!data.name && heading) { data.name = heading[1]; rest = heading[2]; }
          if (!data.role && /工程师|设计师|开发|经理|运营|顾问|专员|分析师|developer|engineer|designer/i.test(rest)) data.role = rest;
          else if (!data.name && (/^[\u3400-\u9fff]{2,4}$/.test(rest) || hashes === 1)) data.name = rest;
          else append('summary', rest);
        }
      }
    }
    if (!Object.values(data).some(Boolean)) throw new Error('没有识别到简历正文，请检查 Markdown 内容。');
    return { data, template: 'classic', title: data.name ? data.name + '的简历' : '' };
  }

  async function read(file) {
    if (!file || typeof file.text !== 'function' || !/\.(json|md|markdown)$/i.test(file.name)) {
      throw new Error('请选择 JSON 或 Markdown 简历文件。');
    }
    let text;
    try { text = (await file.text()).replace(/^\uFEFF/, ''); }
    catch { throw new Error('未能读取文件，请确认它可以打开后重试。'); }
    if (!text.trim()) throw new Error('文件内容为空，请重新选择简历。');
    const result = /\.json$/i.test(file.name) ? fromJSON(text) : fromMarkdown(text);
    result.title ||= file.name.replace(/\.[^.]+$/, '');
    return result;
  }

  window.ResumeReader = { read, fromMarkdown, toJSON };
})();
