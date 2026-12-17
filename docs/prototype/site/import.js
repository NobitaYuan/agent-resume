(() => {
  'use strict';

  let selected, draft = '';
  const errorBox = '<small id="importError" role="alert" style="color:#a2382d;line-height:1.6"></small>';
  const back = btn('import-back', icon('left', 15) + '返回');
  const error = (message, input) => {
    $('#importError').textContent = message;
    input?.focus();
  };
  const route = (act, glyph, label, hint) => btn(act,
    icon(glyph, 21) + `<span><strong>${label}</strong><small>${hint}</small></span>` + icon('right', 16),
    'import-route');

  function importDialog() {
    selected = null;
    draft = '';
    show(headline('导入简历', '导入后会创建一份独立简历，原文件保持不变。') + `
      <style>
        .import-choices{display:grid;gap:10px;margin-bottom:16px}
        .import-choices .import-route{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:14px;
          border:1px solid #e3e1dc;border-radius:12px;padding:15px 16px;text-align:left;white-space:normal;height:auto}
        .import-route:hover{background:#f7f6f3;border-color:#ccc8c1}
        .import-route strong{font-size:14px;font-weight:600}
        .import-route small{margin-top:4px;color:#77746e;font-size:12px;font-weight:400;line-height:1.5}
        .import-route:first-child{background:#282724;border-color:#282724;color:#fff}
        .import-route:first-child small{color:#d6d4cd}
        .import-route:first-child:hover{background:#403f3b}
      </style>
      <div class="import-choices">
        ${route('import-pdf', 'doc', '使用示例 PDF', '用林知夏的简历体验 Agent 导入流程')}
        ${route('import-file', 'folderOpen', '选择本机文件', '支持魔方简历 JSON、演示 JSON 和 Markdown')}
        ${route('import-paste', 'edit', '粘贴 Markdown', '直接粘贴简历原文')}
      </div>
      ${errorBox}
      <div class="note">仅在当前页面模拟，不上传文件或写入磁盘。PDF 仅支持示例。</div>`, 'import-choose');
  }

  function pasteDialog() {
    show(headline('粘贴 Markdown', '可用「工作经历」「项目经历」等标题区分栏目。') + `
      <label>简历原文<textarea id="importText" rows="9" placeholder="# 姓名&#10;求职意向：前端开发工程师&#10;&#10;## 工作经历&#10;…">${esc(draft)}</textarea></label>
      ${errorBox}` + foot('下一步', 'import-parse', '', back), 'import-paste');
    $('#importText').focus();
  }

  function modelOptions() {
    const active = enabled(home) ? home.model : models.findIndex((_, model) => enabled({ model }));
    return models.map(([agent, name], model) => {
      const off = !enabled({ model });
      return `<option value="${model}" ${off ? 'disabled' : ''} ${model === active ? 'selected' : ''}>${agent} · ${name}${off ? '（未启用）' : ''}</option>`;
    }).join('');
  }

  function confirmDialog(file) {
    selected = file;
    const json = /\.json$/i.test(file.name);
    const base = file.sample ? Paper.samples[0].name + ' · ' + Paper.samples[0].role : file.parsed.title;
    const title = unique(base || '导入的简历', library.map(r => r.title));
    const folderFor = name => unique('~/AgentResume/' + name, library.map(r => r.folder));
    const template = Paper.templates.some(t => t.id === home.template) ? home.template : 'classic';
    const hint = json ? '直接导入基本信息和主要栏目的文字，保留支持的模板。头像、富文本样式和自定义栏目不会导入。'
      : file.sample ? '将用预设简历模拟 PDF 识别和 Agent 对话，不读取真实 PDF。'
      : '在本页按标题提取文字，栏目归类可能有误。Agent 对话为模拟，导入后请核对原文。';
    show(headline('确认导入') + `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;overflow-wrap:anywhere">
        ${icon('doc', 16)}<strong>${esc(file.name)}</strong>
      </div>
      <label>简历名称<input id="importTitle" value="${esc(title)}"></label>
      <label>保存文件夹（模拟）<input id="importFolder" value="${esc(folderFor(title))}"></label>
      ${json ? '' : `<div class="formline">
        <label style="min-width:0;flex:2">模板<select id="importTemplate">${Paper.templates.map(t =>
          `<option value="${t.id}" ${t.id === template ? 'selected' : ''}>${t.name}</option>`).join('')}</select></label>
        <label style="min-width:0;flex:3">Agent 和模型<select id="importModel">${modelOptions()}</select></label>
      </div>`}
      ${!json && !available.some(Boolean) ? `<div id="importInactive" class="note">文档导入需要 Agent。${btn('import-enable', '启用模拟 Codex', 'border')}</div>` : ''}
      <div class="note">${hint}</div>${errorBox}` + foot(json ? '导入简历' : '开始导入', 'import-confirm', '', back), 'import-confirm');
    const name = $('#importTitle'), folder = $('#importFolder');
    let auto = true;
    folder.oninput = () => { auto = !folder.value.trim(); };
    name.oninput = () => { if (auto) folder.value = folderFor(name.value.trim()); };
  }

  function startImport() {
    const name = $('#importTitle'), location = $('#importFolder');
    const title = name.value.trim(), folder = location.value.trim();
    if (!title) return error('请填写简历名称。', name);
    if (!folder) return error('请填写模拟保存文件夹。', location);
    if (library.some(r => r.folder === folder)) return error('这个文件夹已有简历，请换一个文件夹或指定子目录。', location);
    const f = selected;
    if (/\.json$/i.test(f.name)) {
      const r = addResume(title, f.parsed.data, f.parsed.template, [], folder);
      close();
      openResume(r);
      toast('已从 JSON 导入一份独立简历');
      return;
    }
    const model = Number($('#importModel').value);
    if (!enabled({ model })) return error('请选择已启用的 Agent。', $('#importModel'));
    const c = compose(model);
    const r = addResume(title, Paper.blank(), $('#importTemplate').value, [f], folder, c);
    close();
    openResume(r);
    c.attachments = [r.files[0]];
    run(r, c, '请按原文导入这份简历。', true);
  }

  $('#source').addEventListener('change', async event => {
    const file = event.target.files[0], status = $('#importError');
    event.target.value = '';
    if (!file || !status || modalMode !== 'import-choose') return;
    if (file.type === 'application/pdf' || !/\.(json|md|markdown)$/i.test(file.name)) {
      return error('请选择 JSON 或 Markdown 文件。PDF 仅支持示例。');
    }
    const button = dlg.querySelector('[data-act="import-file"]');
    button.disabled = true;
    try {
      const parsed = await ResumeReader.read(file);
      if (dlg.open && status.isConnected) confirmDialog({ name: file.name, parsed });
    } catch (err) {
      if (dlg.open && status.isConnected) error(err.message);
    } finally { button.disabled = false; }
  });

  dlg.addEventListener('close', () => {
    if (!dlg.open) { selected = null; draft = ''; }
  });

  function handleImport(act, key, el) {
    switch (act) {
      case 'import': importDialog(); break;
      case 'import-pdf': confirmDialog(demoPDF()); break;
      case 'import-file': $('#source').click(); break;
      case 'import-paste': pasteDialog(); break;
      case 'import-parse':
        draft = $('#importText').value;
        try { confirmDialog({ name: '粘贴的简历.md', parsed: ResumeReader.fromMarkdown(draft) }); }
        catch (err) { error(err.message, $('#importText')); }
        break;
      case 'import-back':
        if (modalMode === 'import-confirm' && draft) pasteDialog();
        else importDialog();
        break;
      case 'import-enable':
        available[0] = true;
        $('#importModel').innerHTML = modelOptions();
        $('#importInactive').remove();
        error('');
        break;
      case 'import-confirm': startImport(); break;
      default: return false;
    }
    return true;
  }

  window.importDialog = importDialog;
  window.handleImport = handleImport;
})();
