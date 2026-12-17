function historyDialog(index=0){
 const versions=cur.versions;
 index=versions[Number(index)]?Number(index):0;
 const v=versions[index];
 const list=versions.map((version,i)=>btn('version',
  `<span>${esc(version.reason)}<small>${esc(version.time)}${i===0?' · 当前版本':''}</small></span>`,
  'version '+(i===index?'on':''),version.id)).join('');
 const preview=snippet(v.data,v.template).replace('class="paper-fit"','class="paper-fit full"');
 const footer=index>0?foot('恢复此版本','restore',v.id):`<div class="foot"><i></i>${btn('cancel','关闭','border')}</div>`;
 show(`${headline('历史版本',cur.title)}
  <div class="history-wrap"><div class="versions">${list}</div>
  <div class="history-preview">${preview}</div></div>${footer}`,'wide history');
}

function editField(key){
 const basic=key==='name';
 const title=basic?'基本信息':fields[key];
 const tips={
  summary:'按回车键换行分段。',
  skills:'每行一组技能，用「类别：内容」区分技能类别。',
  experience:'每段经历以「公司｜职位｜时间」开头，另起一行用「- 」列出工作成果。',
  projects:'每个项目以「项目名称｜角色｜时间」开头，另起一行用「- 」列出主要贡献。',
  education:'每行填写一段经历，可用「学校｜专业与学历｜时间」排版。'
 };
 const form=basic
  ? `<div class="formline multi">${['name','role','phone','email','city'].map(k=>
    `<label for="edit-${k}">${esc(fields[k])}</label><input id="edit-${k}" data-edit="${k}" value="${esc(cur.data[k])}">`
   ).join('')}</div>`
  : `<div class="formline"><textarea rows="10" aria-label="${esc(title)}" data-edit="${esc(key)}">${esc(cur.data[key])}</textarea></div>`;
 show(headline('编辑'+title,tips[key])+form+foot('保存修改','save',key),'edit-dialog');
}

function settings(){
 const rows=available.map((installed,i)=>{
  const [name,,logo]=models[i*2];
  return `<div class="setting">${icon(logo,24)}<div><strong>${esc(name)}</strong>
   <small>${installed?'已安装并登录':'未安装'}</small></div><i></i>
   ${btn('enable',installed?'停用':'模拟安装并登录','border',i)}</div>`;
 }).join('');
 show(headline('Agent 设置','这里仅模拟安装和登录状态，不会更改本机配置。')+rows+foot('完成','done-settings'));
}

function modelMenu(el){
 const c=session();
 const choices=models.map(([agent,model,logo],i)=>btn('model',
  `${icon(logo,19)}<span>${esc(model)}<small>${esc(agent)}${available[+(i>1)]?'':' · 未安装'}</small></span><i></i>${c.model===i?icon('check'):''}`,
  'choice',i)).join('');
 const efforts=['低','中','高'].map(e=>btn('effort',e,c.effort===e?'on':'',e)).join('');
 float(el,`<div class="caption">模型</div>${choices}
  <div class="caption">推理强度</div><div class="tabs">${efforts}</div>
  ${btn('settings',icon('settings')+'Agent 设置','choice')}`,'model-menu');
}
