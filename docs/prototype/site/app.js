'use strict';
const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s)), root=$('#app'),dlg=$('#modal'), pop=$('#pop');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const btn=(act,html,cls='',key='',tip='')=>`<button type="button" data-act="${act}" data-key="${esc(key)}" class="${cls}" ${tip?`title="${esc(tip)}" aria-label="${esc(tip)}"`:''}>${html}</button>`;
const ib=(act,ic,tip,key='',cls='')=>btn(act,icon(ic,18),'ib '+cls,key,tip);
const fields={name:'姓名',role:'求职意向',phone:'手机',email:'邮箱',city:'所在城市',summary:'个人简介',skills:'专业技能',experience:'工作经历',projects:'项目经历',education:'教育背景'};
const models=[['Codex','GPT-5.4','codex'],['Codex','GPT-5.3-Codex','codex'],['Claude Code','Claude Sonnet 4.6','claude'],['Claude Code','Claude Opus 4.6','claude']];
const tpl=id=>Paper.templates.find(t=>t.id===id)?.name||'空白简历';
const uid=(()=>{let n=0;return ()=>String(++n)})();
const now=()=>new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const compose=(model=0)=>({id:uid(),title:'新对话',text:'',attachments:[],messages:[],model,effort:'高',job:0});
let library=[],home,cur=null,page='home',tab='sections',mobile='',leftClosed=false,rightClosed=false,smallNav=false,editing='',zoom=1,follow=true,query='',listMode=false,available=[true,true],form,source,modalMode='',toastTimer,dragging=0;
const session=()=>cur?cur.chats.find(t=>t.id===cur.active):home;
const enabled=c=>available[+(c.model>1)];
const get=id=>library.find(x=>x.id===id);
const makeFile=(name,extra={})=>({name,...extra});
const demoPDF=()=>makeFile('林知夏 · 原简历.pdf',{sample:true});
function toast(msg){
 if(dlg.open){const warning=dlg.querySelector('[role="alert"]')||dlg.appendChild(document.createElement('p'));warning.setAttribute('role','alert');warning.textContent=msg;return}
 const t=$('#toast');t.textContent=msg;t.classList.add('seen');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('seen'),2200)
}
function snapshot(r,reason){
 r.versions.unshift({id:uid(),data:{...r.data},template:r.template,reason,time:now()});
 r.versions.length=Math.min(30,r.versions.length);r.updated='刚刚';
}
function unique(base,items){let name=base;for(let i=2;items.includes(name);i++)name=`${base} (${i})`;return name}
function addResume(title,data,template='classic',files=[],folder='',chat=compose()){
 title=unique(title.trim()||'未命名简历',library.map(r=>r.title));
 const r={id:uid(),title,folder:unique(folder||'~/AgentResume/'+title,library.map(r=>r.folder)),template,data:{...data},files:[],chats:[chat],active:chat.id,versions:[]};
 addFiles(r,files);snapshot(r,'创建简历');library.unshift(r);return r;
}
function addFiles(r,files){
 return files.map(f=>{
 if(r.files.includes(f))return f;
 const name=unique(f.name,['resume.json',...r.files.map(x=>x.name)]);
 const saved={...f,name};r.files.push(saved);return saved;
 })
}
function reset(){
 library.forEach(r=>r.chats.forEach(c=>clearTimeout(c.job)));library=[];home={...compose(),template:'blank',folder:''};
 available=[true,true];let titles=['前端开发工程师','产品设计师','AI 产品经理'];
 for(let i=2;i>=0;i--){
 const r=addResume(titles[i],Paper.samples[i],Paper.templates[i].id,[makeFile('岗位描述.md',{text:`${titles[i]}\n\n负责核心产品迭代，重视用户体验、工程质量与跨团队协作。\n\n请提供一段你主导过的项目经历，说明行动和具体结果。`}),makeFile('项目复盘.txt',{text:Paper.samples[i].projects})]);
 r.updated=['12 分钟前','昨天 16:32','3 天前'][i];
 if(!i){
  const old=r.data.summary;r.data.summary='从事前端开发，熟悉常用前端工具及组件开发，参与多个项目。';
  r.versions[0].data={...r.data};r.versions[0].time='昨天 16:08';r.data.summary=old;snapshot(r,'优化个人简介');r.versions[0].time='12 分钟前';r.updated='12 分钟前';
  const c=r.chats[0];c.title='优化个人简介';c.messages=[{type:'user',text:'根据工作经历，把个人简介写得更聚焦一些。'},{type:'agent',text:'已把个人简介的重点放在前端工程化和项目经验上。你可以点击简历中的内容继续调整。',tool:'commit-resume',field:'summary',rev:r.versions[0].id}];
 }
 }
 goHome()
}
function goHome(next='home'){cur=null;page=next;query='';mobile='';editing='';render()}
function openResume(r){cur=r;page='desk';follow=true;zoom=1;tab='sections';mobile='';editing='';leftClosed=false;rightClosed=false;render()}
function headline(title,sub=''){return `<div class="modal-head"><div><h2>${esc(title)}</h2>${sub?`<p>${esc(sub)}</p>`:''}</div>${ib('cancel','close','关闭')}</div>`}
function show(content,mode=''){
 hidePop();dlg.className=mode;dlg.innerHTML=content;modalMode=mode;
 if(!dlg.open)dlg.showModal();dlg.scrollTop=0;scaleAll();
}
function close(){dlg.close();modalMode='';dlg.innerHTML='';hidePop()}
function foot(label,action,key='',lead=''){return `<div class="foot">${lead}<i></i>${btn('cancel','取消','border')}${btn(action,label,'primary',key)}</div>`}
function hidePop(){pop.hidden=true;pop.innerHTML=''}
function float(el,s,cls=''){
 const b=el.getBoundingClientRect();pop.className=cls;pop.innerHTML=s;pop.hidden=false;
 const w=pop.offsetWidth,h=pop.offsetHeight;pop.style.left=Math.max(10,Math.min(innerWidth-w-10,b.left+(b.left>innerWidth/2?b.width-w:0)))+'px';
 pop.style.top=Math.max(8,Math.min(innerHeight-h-8,b.bottom+7+h>innerHeight?b.top-h-7:b.bottom+7))+'px'
}
const snippet=(data,t)=>`<div class="paper-fit">${Paper.html(data,t)}</div>`;
function scaleAll(){
 $$('.paper-fit').forEach(f=>{if(!f.firstElementChild||!f.clientWidth)return;
 const base=f.closest('.canvas');let k=f.clientWidth/794;
 if(base)k=Math.min(1.12,(base.clientWidth-(innerWidth<650?20:64))/794)*zoom;
 f.firstElementChild.style.transformOrigin='0 0';f.firstElementChild.style.transform=`scale(${k})`;
 if(base||f.classList.contains('full')){f.style.width=Math.round(794*k)+'px';f.style.height=Math.ceil(f.firstElementChild.offsetHeight*k)+'px'}
 });
}
const modelName=c=>enabled(c)?`${icon(models[c.model][2],18)}${esc(models[c.model][1])}${icon('down',13)}`:`${icon('settings')}设置 Agent`;
const composer=(c,top=false)=>`<section class="composer ${top?'hero-input':''}">
 ${c.attachments.length?`<div class="attachments">${c.attachments.map((f,i)=>btn('detach',icon('doc',14)+`<span>${esc(f.name)}</span>`+icon('close',13),'tag',i,'移除 '+f.name)).join('')}</div>`:''}
 <textarea id="ask" rows="2" aria-label="输入消息" placeholder="${top?'描述你的目标岗位，或拖入素材开始写简历…':'说说你想怎么改，或拖入素材…'}">${esc(c.text)}</textarea>
 <div class="compose-tools">${ib('attach','clip','添加附件')}
 ${top?btn('location',icon('folder')+`<span>${esc(home.folder.split(/[\\/]/).pop()||'默认目录')}</span>`+icon('down',13),'picker location')+btn('choose',icon('template')+tpl(home.template)+icon('down',13),'picker template'):''}
 <i></i>${btn('models',modelName(c),'picker model','',enabled(c)?models[c.model][0]+' · '+c.effort:'Agent 设置')}
 ${btn(c.job?'stop':'send',icon(c.job?'stop':'send',19),'send'+(c.text.trim()||c.job?' active':''),'',c.job?'停止':'发送')}
 </div></section>`;
function sidebar(){
 return `<aside class="nav ${smallNav?'mini':''} ${mobile==='nav'?'reveal':''}">
 <div class="brand">${icon('logo',29)}<b>AgentResume</b>${ib('nav','panel','折叠侧栏')}</div>
 ${btn('home',icon('resume',18)+'<span>我的简历</span>','navitem '+(page==='home'?'on':''),'','我的简历')}
 ${btn('templates',icon('template',18)+'<span>简历模板</span>','navitem '+(page==='templates'?'on':''),'','简历模板')}
 ${btn('location',icon('folderOpen',18)+'<span>打开文件夹</span>','navitem','open','打开文件夹')}
 <div class="recent"><div class="caption">最近打开</div>
 ${library.slice(0,5).map(r=>btn('open',icon('doc',16)+`<span>${esc(r.title)}</span>`,'navitem recent-row',r.id)).join('')}</div>
 <i></i>
 ${btn('settings',icon('settings',18)+'<span>Agent 设置</span><em class="status '+(available.some(Boolean)?'':'off')+'"></em>','navitem','','Agent 设置')}
 <div class="navfoot">${btn('guide',icon('info',17)+'<span>原型说明</span>','navitem','','原型说明')}${ib('reset','history','重置演示')}</div>
 </aside>`
}
function cards(){
 const results=library.filter(r=>(r.title+' '+r.data.name+' '+r.data.role).toLowerCase().includes(query.toLowerCase()));
 return results.map(r=>`<article class="resume-card">
 ${btn('open',`<div class="stage ${r.template}">${snippet(r.data,r.template)}</div><div class="card-caption"><strong>${esc(r.title)}</strong><small>${esc(r.updated)} 编辑</small></div>`,'card-open',r.id)}
 ${ib('menu','more','更多操作',r.id)}</article>`).join('')||`<div class="empty">${icon('search',25)}${query?'没有匹配的简历':'还没有简历，从上方新建一份吧'}</div>`
}
function sheetButtons(act,sel=''){
 return `<div class="templates">${Paper.templates.map((t,i)=>btn(act,`<div class="stage ${t.id}">${snippet(Paper.example(),t.id)}</div><strong>${t.name}${sel===t.id?icon('check'):''}</strong>`,'tpl-option '+(sel===t.id?'selected':''),t.id)).join('')}</div>`
}
function homePage(){
 return `<div class="shell">${sidebar()}<main class="home"><div class="top-mobile">${ib('nav','panel','导航')}${icon('logo',24)} AgentResume</div>
 <div class="home-in">
 ${page==='templates'?`<h1>简历模板</h1><p class="sub">选择喜欢的版式开始创建，内容和样式之后都能修改。</p>${sheetButtons('template-start')}`:`
 <section class="hero">
 <h1>今天想写一份怎样的简历<span>？</span></h1>
 ${composer(home,true)}
 <div class="starter">${btn('starter',icon('spark',15)+'从工作经历生成','hint','根据我的工作经历，帮我生成一份前端开发简历。')}${btn('starter',icon('brief',15)+'匹配目标岗位','hint','我想应聘 AI 产品经理，请帮我梳理应该突出的能力。')}${btn('starter',icon('doc',15)+'参考旧简历','hint','参考我提供的旧简历，整理出一份新的简历。')}</div>
 </section>
 <div class="section-top"><h2>我的简历 <small>${library.length}</small></h2><i></i>${ib('search','search','搜索简历')}${ib('layout',listMode?'grid':'list',listMode?'网格视图':'列表视图')}<span class="sep"></span>
 ${btn('import',icon('import')+'导入简历','border')}${btn('create',icon('plus',18)+'新建简历','primary')}</div>
 <div id="searchbar" ${query?'':'hidden'}><input id="search" placeholder="搜索名称、姓名或岗位" value="${esc(query)}">${ib('clear-search','close','关闭搜索')}</div>
 <div id="cards" class="cards ${listMode?'rows':''}">${cards()}</div>`}
 </div></main>${mobile?btn('veil','','veil','','关闭侧栏'):''}</div>`
}

function side(){
 const row=(k,n)=>btn('edit',icon('doc',15)+`<span>${n}</span>`+icon('right',14),'entry',k);
 return `<aside class="left ${mobile==='left'?'reveal':''}"><div class="tabs">${btn('tab','简历内容',tab==='sections'?'on':'','sections')}${btn('tab','素材文件',tab==='files'?'on':'','files')}</div>
 ${tab==='sections'?`<div class="stack">${row('name','基本信息')}${['summary','skills','experience','projects','education'].map(k=>row(k,fields[k])).join('')}</div>
 ${btn('switch-tpl',icon('template')+tpl(cur.template)+'<i></i>'+icon('chevrons',15),'entry template-row')}`:`
 <div class="folder-label">${icon('folderOpen',16)}<span>${esc(cur.folder)}</span></div>
 <div class="stack files">${btn('file',icon('doc',15)+'resume.json','entry','-1')}${cur.files.map((f,i)=>btn('file',icon('doc',15)+`<span>${esc(f.name)}</span>`,'entry',i)).join('')}</div>
 ${btn('attach',icon('plus')+'添加素材','border','files')}<p class="note">文件仅供本次体验使用。</p>`}
 <i></i>${btn('guide',icon('info',15)+'交互原型 · 仅本次有效','info-line')}</aside>`
}
function message(m){
 if(m.type==='status')return `<div class="notice">${esc(m.text)}</div>`;
 return `<div class="msg ${m.type}">${m.type==='agent'?`<div class="by">${icon(models[m.model||0][2],19)}${models[m.model||0][0]}</div>`:''}
 ${m.files?.length?`<div class="file-names">${m.files.map(f=>esc(f)).join(' · ')}</div>`:''}
 <div class="msg-text">${esc(m.text)}</div>
 ${m.tool?btn('receipt',icon('check',15)+`<span>${m.tool} · 已保存</span>`+icon('right',15),'receipt',m.rev):''}</div>`
}
function chatPane(){
 const c=session()
 return `<aside class="right ${mobile==='right'?'reveal':''}">
 <div class="chat-head">${btn('chats',icon('chat')+`<span>${esc(c.title)}</span>`+icon('down',14),'chat-title')}<i></i>${ib('new-chat','plus','新对话')}${ib('toggle-chat','panel','收起对话','','flip')}</div>
 <div class="messages">${c.messages.length?c.messages.map(message).join(''):`<div class="welcome">${icon('spark',28)}<strong>想从哪里开始？</strong><p>可以让我整理素材、修改简历，<br>也可以只聊聊目标岗位。</p></div>`}
 ${c.job?`<div class="pending"><span></span>正在${c.importing?'读取文档':'整理内容'}…</div>`:''}
 </div>
 <div class="chat-bottom">
 ${c.job?'':`<div class="suggestions">${[cur.data.name&&!cur.data.name.includes('示例')?'优化个人简介':'生成示例简历','精简项目经历','分析岗位匹配度'].map(s=>btn('quick',s,'hint',s)).join('')}</div>`}
 ${composer(c)}
 <div class="mock-label">${icon('info',13)} 模拟 Agent · 不会发送到真实模型</div></div></aside>`
}
function desk(){
 return `<div class="desk ${leftClosed?'no-left':''} ${rightClosed?'no-right':''}">
 <header class="bar">${ib('home','left','返回首页')}${ib('toggle-left','panel','简历内容与素材')}<div class="divider"></div>
 ${btn('rename',`<strong>${esc(cur.title)}</strong>`+icon('edit',14),'work-title',cur.id)}
 <span class="saved">${icon('check',14)}本次已保存</span><i></i>
 ${btn('history',icon('history')+'<span>历史版本</span>','ghost','','历史版本')}
 ${btn('export',icon('export')+'<span>导出</span>','border','','导出')}
 ${btn('toggle-chat',icon('chat')+'<span>对话</span>','primary','','对话')}
 </header><div class="desk-body">${side()}
 <main class="main"><div class="canvas"><div class="sheet-wrap">${snippet(cur.data,cur.template)}</div></div>
 <div class="dock">${ib('zoom','minus','缩小','-1')}${btn('zoom',Math.round(zoom*100)+'%','zoom','0','适应宽度')}${ib('zoom','plus','放大','1')}<div class="divider"></div>
 ${btn('switch-tpl',icon('template',16)+'模板','ghost')}${btn('edit',icon('edit',15)+'编辑','ghost','name')}</div></main>
 ${chatPane()}${mobile?btn('veil','','veil','','关闭面板'):''}</div></div>`
}
function render(keep=false){
 const pos=keep?$('.canvas')?.scrollTop||0:0,h=keep?$('.home')?.scrollTop||0:0;
 const focus=keep&&document.activeElement?.id==='ask', caret=focus?$('#ask').selectionStart:0;
 hidePop();root.innerHTML=cur?desk():homePage();scaleAll();
 if(cur){$('.canvas').scrollTop=pos;$('.messages').scrollTop=$('.messages').scrollHeight}
 else $('.home').scrollTop=h;
 if(focus&&$('#ask')){$('#ask').focus({preventScroll:true});$('#ask').setSelectionRange(caret,caret)}
 document.title=(cur?cur.title:page==='home'?'我的简历':'简历模板')+' · AgentResume'
}
function showChange(key){
 const n=$(`.canvas .paper [data-field="${key}"]`);if(!n)return;
 const canvas=$('.canvas'),b=n.getBoundingClientRect(),c=canvas.getBoundingClientRect();
 if(follow&&(b.bottom>c.bottom-64||b.top<c.top))canvas.scrollBy({top:b.top-c.top-90,behavior:'smooth'});
 n.classList.add('flash');setTimeout(()=>n.classList.remove('flash'),3000)
}
function newDialog(mode,id){
 form={template:id||'blank',mode};const t=form.template;
 show(headline(mode==='choose'?'选择模板':'新建简历')+
 (mode==='create'?`<div class="formline"><label>简历名称<input id="newtitle" placeholder="未命名简历"></label><label>保存位置（模拟）<input id="newdir" placeholder="~/AgentResume/简历名称"></label></div>`:'')+
 `<h3>从空白开始</h3>${btn('pick-tpl',`${icon('filePlus',25)}<div><b>空白简历</b><small>使用内置默认模板，从空白开始</small></div><i></i>${mode==='choose'?'选择':'立即创建'} ${icon('right',16)}`,'blank-row '+(t==='blank'?'selected':''),'blank')}
 <h3>从模板开始</h3>${sheetButtons('pick-tpl',t)}`,'wide')
}
function locationDialog(open){
 show(headline(open?'打开文件夹':'选择简历目录','以下为模拟目录，不访问真实文件系统。')+
 `<div class="paths">${!open?btn('folder',icon('folder')+'默认目录 · ~/AgentResume/','entry',''):''}
 ${library.map(r=>btn('folder',icon('folderOpen')+`<span>${esc(r.folder)}</span>`,'entry',r.folder)).join('')}</div>
 <label>其他文件夹<input id="path" placeholder="D:\\求职\\春招" value="${esc(open?'':home.folder)}"></label>`+foot(open?'打开':'使用此目录','use-path'),open?'open-folder':'select-folder')
}
function chooseFolder(path){
 const open=modalMode==='open-folder',match=library.find(r=>r.folder===path);
 if(open&&!path)return toast('请输入目录');
 close();if(open&&match)return openResume(match);
 if(open){
  newDialog('create','blank');$('#newdir').value=path;$('#newtitle').value=path.split(/[\\/]/).pop()
 }else{home.folder=path;if(match)home.template=match.template;render(true);toast(match?'发送后将打开已有简历':'已选择保存位置')}
}
function fileData(f){return f?.sample?{data:{...Paper.samples[0]},title:'林知夏 · 前端开发工程师',template:'classic'}:f?.parsed}
function menu(el,r){float(el,[['rename','edit','重命名'],['copy','copy','复制简历'],['export','export','导出简历'],['remove','trash','从列表移除']].map(([a,k,l])=>btn(a,icon(k,16)+l,'choice '+(a==='remove'?'danger':''),r.id)).join(''))}
function saveJSON(r){
 const a=document.createElement('a');a.download=r.title+'-demo.json';
 a.href=URL.createObjectURL(new Blob([JSON.stringify(ResumeReader.toJSON(r.data,r.template,r.title),null,2)],{type:'application/json'}));
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);close()
}


function switchChat(r,c){
 r.active=c.id;mobile=innerWidth<=860?'right':'';rightClosed=false;render(true)
}
function run(r,c,prompt,importing=false){
 if(c.job)return toast('请先停止当前任务或等待完成');
 const input=prompt.trim();if(!input)return;
 const files=c.attachments.slice();c.attachments=[];c.text='';c.importing=importing;
 if(c.title==='新对话')c.title=importing?'导入旧简历':input.slice(0,18);
 c.messages.push({type:'user',text:input,files:files.map(f=>f.name)});
 const model=c.model;
 c.job=setTimeout(()=>{
  c.job=0;const d={...r.data},m={type:'agent',model};
  const a=fileData(files.length?files.find(x=>x.parsed||x.sample):/导入|补充/.test(input)?r.files.slice().reverse().find(x=>x.parsed||x.sample):null);
  let reason='',field='summary',tool='commit-resume',reply='',change=null;
  const gen=/生成|制作|创建|帮我写|做一份|写一份|整理出/.test(input);
  if(!importing&&/不(?:要)?(?:修改|导入|更改|写入)|只(?:分析|讨论|对比)/.test(input)){
    reply='可以先按目标岗位对比经历和技能，再决定要保留哪些内容。本轮仅讨论，没有修改简历。'
  }else if(importing||/导入|替换整份/.test(input)){
    if(a){change={...a.data};field='name';reason='导入简历';tool='import-resume';reply='已按原文导入可识别的主要栏目，保留当前模板。请对照原件检查内容。'}
    else reply='原型可读取 Markdown 和演示 JSON。要体验 PDF 导入，请从首页选择「导入简历」里的示例 PDF。'
  }else if(/仅分析|只分析|不要改|不修改|匹配|对比|分析|建议|面试|梳理/.test(input)&&!gen){
    reply=d.role?`以「${d.role}」为目标，建议优先展示项目中的个人职责与可核实的成果。面试时可以准备一个关键决策的背景、取舍和结果。\n\n这次只做分析，没有修改简历。`:'建议先明确目标岗位，再按相关性整理工作经历和项目。你可以试试下方的「生成示例简历」。'
  }else if(/补充|添加/.test(input)&&/项目/.test(input)&&a?.data.projects){
    change={...d,projects:[d.projects,a.data.projects].filter(Boolean).join('\n')};field='projects';reason='补充项目经历'
  }else if(gen){
    const n=/设计/.test(input)?1:/产品/.test(input)?2:0;
    change=a?{...a.data}:{...Paper.samples[n]};
    if(d.name&&!d.name.includes('示例')&&!a){change={...d,summary:[d.role,d.skills.split('\n')[0]].filter(Boolean).join(' · ')||d.summary}}
    reason='生成简历';field='name';reply=a?'已根据附件整理主要栏目，请检查文字和日期。':'已模拟生成简历。演示使用虚构样例，可以直接点击纸张修改。'
  }else if(/项目/.test(input)&&/精简|简化|缩短|优化|修改|润色|改写/.test(input)){
    if(d.projects){
     const rows=d.projects.split('\n');let count=0;
     let value=rows.filter(l=>{if(!l.startsWith('-')){count=0;return true}return ++count===1}).join('\n');
     if(value===d.projects)value=rows.map(l=>l.length>42?l.split('，')[0].slice(0,40)+'。':l).join('\n');
     if(value===d.projects&&rows.length>1)value=rows.slice(0,-1).join('\n');
     change={...d,projects:value};field='projects';reason='精简项目经历'
    }else reply='目前没有项目内容。可以先生成示例简历，再试试精简项目经历。'
  }else if(/优化|润色|精简|简介|改写/.test(input)){
    if(!d.name&&!d.summary)reply='这份简历还没有个人信息，可以先试试「生成示例简历」。'
    else{
     const intro=['专注在线协作与可视化的前端工程师，擅长用 React 和 TypeScript 构建编辑器、组件库与性能监控工具。','聚焦企业工具与移动端体验，擅长把用户研究转化为可落地的设计系统和端到端交互方案。','关注 AI 产品从需求验证到落地，擅长梳理用户场景、设计评估方案和推动跨团队交付。'];
     const n=Paper.samples.findIndex(s=>s.name===d.name);
     let value=n>=0?intro[n]:[d.role,d.skills.split('\n')[0],d.summary.split('。')[0]].filter(Boolean).join(' · ');
     if(value===d.summary)value=n>=0?Paper.samples[n].summary:d.summary.split(/[，。]/)[0]+'。';
     change={...d,summary:value};reason='优化个人简介'
    }
  }else reply='这是本地交互演示。可以直接试试下方的快捷指令，或点击简历编辑内容。没有调用真实模型。';
  if(change&&JSON.stringify(change)!==JSON.stringify(d)){
    r.data=change;snapshot(r,reason);m.rev=r.versions[0].id;m.tool=tool;
    m.text=reply||`已${reason}，其余栏目保持不变。点击下方记录可以预览并恢复历史版本。`;
  }else m.text=reply||'没有需要保存的变化，当前简历保持不变。';
  c.messages.push(m);
  if(cur===r){render(true);if(m.tool){showChange(field);toast(reason+' · 已保存')}}else if(!cur)render(true);
 },importing?1350:950);
 render(true)
}
function send(c,input){
 if(!enabled(c))return settings();
 if(!input.trim())return toast('请输入消息');
 if(!cur){
  const existing=library.find(r=>r.folder===home.folder);
  const title=/产品/.test(input)?'AI 产品经理':/设计/.test(input)?'产品设计师':/前端/.test(input)?'前端开发工程师':'新简历';
  const r=existing||addResume(title,home.template==='blank'?Paper.blank():Paper.example(),home.template==='blank'?'classic':home.template,[],home.folder,c);
  if(existing){existing.chats.unshift(c);existing.active=c.id}
  c.attachments=addFiles(r,c.attachments);
  home={...compose(c.model),template:'blank',folder:''};
  openResume(r);if(innerWidth<=860)mobile='right';
 }
 run(cur,c,input)
}
let destination='chat';
async function attachFiles(items,where='chat'){
 const c=session(),r=cur;const files=[];
 for(const file of items){
   const f=makeFile(file.name);
   if(file.size<1024*1024&&/\.(json|md|markdown)$/i.test(file.name)){
     try{f.parsed=await ResumeReader.read(file)}catch{}
   }
   files.push(f)
 }
 if(!files.length)return;
 const added=r?addFiles(r,files):files;
 if(where!=='files')c.attachments.push(...added);
 render(true);toast('已添加 '+files.length+' 份素材，未更改简历')
}
function simpleDialog(title,content,action,id='',label='确定'){
 show(headline(title)+content+foot(label,action,id))
}
function chooseTemplate(key){
 if(modalMode==='wide switch'){
  close();if(cur.template===key)return;
  cur.template=key;snapshot(cur,'切换至'+tpl(key));render();return toast('已更换模板，简历正文已保留')
 }
 if(form.mode==='choose'){home.template=key;close();render(true);return}
 const dir=$('#newdir').value.trim(),match=library.find(r=>r.folder===dir);
 const title=$('#newtitle').value.trim();close();
 if(match){openResume(match);return toast('已打开已有简历，未覆盖原文件')}
 const r=addResume(title,key==='blank'?Paper.blank():Paper.example(),key==='blank'?'classic':key,[],dir);openResume(r)
}
function saveManual(key){
 const next={...cur.data};$$('#modal [data-edit]').forEach(el=>next[el.dataset.edit]=el.value);
 close();mobile='';if(JSON.stringify(next)!==JSON.stringify(cur.data)){
 cur.data=next;snapshot(cur,'手动编辑'+(key==='name'?'基本信息':fields[key]));render(true);showChange(key);toast('已保存修改')
 }else render(true)
}
function showFile(key){
 const r=cur,f=r.files[key],file=key==='-1'?null:f;
 show(headline(file?file.name:'resume.json','本次会话的模拟文件')+`<pre>${esc(!file?JSON.stringify(ResumeReader.toJSON(r.data,r.template,r.title),null,2):file.text||Object.values(fileData(file)?.data||{}).join('\n')||'该附件在原型中仅保留文件名。')}</pre>`+(file?foot('添加到对话','cite',key):btn('cancel','关闭','border')),'edit-dialog')
}


function act(a,k,el){
 const c=session(),r=get(k)||cur;
 if(handleImport(a,k,el))return;
 switch(a){
 case 'home':return goHome()
 case 'templates':return goHome('templates')
 case 'nav':if(innerWidth<=860)mobile=mobile?'':'nav';else smallNav=!smallNav;break;
 case 'veil':mobile='';break;
 case 'open':return openResume(r)
 case 'search':$('#searchbar').hidden=false;$('#search').focus();return;
 case 'clear-search':query='';break;
 case 'layout':listMode=!listMode;break;
 case 'guide':return show(headline('AgentResume · 交互原型')+`<p>先从首页导入示例 PDF，或打开一份已有简历。点击纸张可以手动编辑，也可以在右侧试试「优化个人简介」。</p><p>从顶栏的「历史版本」查看每次提交，选择旧版本即可恢复。尝试在同一份简历下新建对话或切换 Agent。</p><p class="note">本页仅模拟桌面端、目录和 Agent。使用虚构示例，不联网，不写入你的简历文件。刷新或重置会清空本次操作。</p>`+btn('cancel','开始体验','primary'))
 case 'reset':return simpleDialog('重置演示','<p>本次体验中的操作将被清空，恢复为三份示例简历。</p>','do-reset','','重置')
 case 'do-reset':close();smallNav=false;listMode=false;return reset()
 case 'cancel':close();break;
 case 'location':return locationDialog(k==='open')
 case 'folder':return chooseFolder(k)
 case 'use-path':return chooseFolder($('#path').value.trim())
 case 'menu':return menu(el,r)
 case 'create':return newDialog('create','blank')
 case 'choose':return newDialog('choose',home.template)
 case 'template-start':return openResume(addResume(tpl(k),Paper.example(),k))
 case 'pick-tpl':return chooseTemplate(k)
 case 'switch-tpl':return show(headline('更换模板','只切换样式，保留当前简历内容。')+sheetButtons('pick-tpl',cur.template),'wide switch')
 case 'rename':case 'copy':
  return simpleDialog(a==='copy'?'复制简历':'重命名简历',`<label>简历名称<input id="title" value="${esc(r.title+(a==='copy'?' · 副本':''))}"></label>`+(a==='copy'?'<label><input type="checkbox" id="include" checked> 同时复制素材文件</label><p class="note">副本有独立的会话和版本历史。</p>':''),a+'-ok',r.id)
 case 'copy-ok':case 'rename-ok':{
  const t=$('#title').value.trim();if(!t)return toast('请输入简历名称');
  if(a==='copy-ok'){const copy=addResume(t,r.data,r.template,$('#include').checked?r.files:[]);close();return openResume(copy)}
  r.title=t;close();break;
 }
 case 'remove':return simpleDialog('从列表移除',`<p>移除「${esc(r.title)}」的演示卡片，不影响任何本地文件。</p>`,'remove-ok',r.id,'移除')
 case 'remove-ok':r.chats.forEach(x=>clearTimeout(x.job));library=library.filter(x=>x!==r);close();break;
 case 'export':return show(headline('导出演示简历','仅导出演示数据，不用于替代正式的魔方简历。')+btn('json',icon('doc',22)+'下载演示 JSON','blank-row',r.id)+btn('print',icon('export',22)+'打印 / 另存为 PDF','blank-row',r.id))
 case 'json':return saveJSON(r)
 case 'print':{close();const area=document.createElement('section');area.id='print';area.innerHTML=Paper.html(r.data,r.template);document.body.append(area);window.print();area.remove();return}
 case 'attach':destination=k||'chat';$('#attach').click();return;
 case 'detach':c.attachments.splice(+k,1);break;
 case 'starter':
  c.text=k;
  if(k.startsWith('参考我提供')&&!c.attachments.length){c.attachments=[demoPDF()];c.text='请按原文导入这份旧简历。'}
  render(true);$('#ask').focus();return;
 case 'send':return send(c,c.text)
 case 'stop':clearTimeout(c.job);c.job=0;c.messages.push({type:'status',text:'已停止 · 未保存本次改动'});break;
 case 'quick':return send(c,k)
 case 'models':return modelMenu(el)
 case 'model':{
  if(!enabled({model:+k}))return settings();
  if(c.job)return toast('请等本轮完成或先停止');
  if(cur&&models[c.model][0]!==models[k][0])c.messages.push({type:'status',text:'已切换至 '+models[k][0]+' · 使用当前简历继续'});
  c.model=+k;break
 }
 case 'effort':c.effort=k;toast('推理强度 · '+k);break;
 case 'settings':return settings()
 case 'enable':available[k]=!available[k];return settings()
 case 'done-settings':if(!enabled(c)&&available.some(Boolean))c.model=available[0]?0:2;close();break;
 case 'toggle-left':if(innerWidth<=1100)mobile=mobile==='left'?'':'left';else leftClosed=!leftClosed;break;
 case 'toggle-chat':if(innerWidth<=860)mobile=mobile==='right'?'':'right';else rightClosed=!rightClosed;break;
 case 'tab':tab=k;break;
 case 'zoom':zoom=+k===0?1:Math.max(.6,Math.min(1.6,zoom+Number(k)*.1));break;
 case 'edit':return editField(k)
 case 'save':return saveManual(k)
 case 'history':return historyDialog()
 case 'receipt':case 'version':{
  const index=cur.versions.findIndex(v=>v.id===k);
  if(index<0)return toast('此记录已超出最近 30 个版本');
  return historyDialog(index)
 }
 case 'restore':{
  const v=cur.versions.find(x=>x.id===k);if(!v)return toast('该历史版本已不可用');
  cur.data={...v.data};cur.template=v.template;snapshot(cur,'恢复历史版本');close();render();toast('已恢复为选中的版本');return;
 }
 case 'new-chat':{const n=compose(c.model);cur.chats.unshift(n);return switchChat(cur,n)}
 case 'chats':return float(el,`<div class="caption">当前简历的对话</div>`+cur.chats.map(x=>btn('chat',icon('chat',15)+`<span>${esc(x.title)}</span>`+(x.id===c.id?icon('check',15):''),'choice',x.id)).join('')+btn('new-chat',icon('plus',15)+'新对话','choice'),'threads')
 case 'chat':return switchChat(cur,cur.chats.find(x=>x.id===k))
 case 'file':return showFile(k)
 case 'cite':c.attachments.push(cur.files[k]);close();mobile=innerWidth<=860?'right':'';rightClosed=false;break;
 default:return;
 }
 render(true)
}
document.addEventListener('click',e=>{
 const t=e.target.closest('button[data-act]');
 if(e.target===dlg&&e.clientX!==undefined){const b=dlg.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom){close();render(true);return}}
 const f=e.target.closest('.canvas [data-field]');
 const within=pop.contains(e.target);if(!within||t)hidePop();
 if(t)act(t.dataset.act,t.dataset.key,t);
 else if(f)editField(f.dataset.field)
})
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!dlg.open){if(!pop.hidden)hidePop();else if(mobile){mobile='';render(true)}}
 if(e.target.id==='ask'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(session(),session().text)}
})
dlg.addEventListener('cancel',e=>{e.preventDefault();close();render(true)})
document.addEventListener('input',e=>{
 if(e.target.id==='ask'){const c=session();c.text=e.target.value;$('.send').classList.toggle('active',!!c.text.trim()||!!c.job)}
 if(e.target.id==='search'){query=e.target.value;$('#cards').innerHTML=cards();scaleAll()}
})
$('#attach').onchange=e=>{attachFiles(Array.from(e.target.files),destination);e.target.value=''}
window.addEventListener('resize',()=>{hidePop();if(mobile&&innerWidth>1100){mobile='';render(true)}scaleAll()})
for(const evt of ['wheel','touchmove','pointerdown'])document.addEventListener(evt,e=>{if(e.target.closest('.canvas'))follow=false},{passive:true})
function isFile(e){return e.dataTransfer?.types.includes('Files')}
window.addEventListener('dragenter',e=>{if(isFile(e)&&!dlg.open&&page!=='templates'){dragging++;$('#drop').classList.add('on')}})
window.addEventListener('dragleave',e=>{if(isFile(e)&&--dragging<=0){dragging=0;$('#drop').classList.remove('on')}})
window.addEventListener('dragover',e=>{if(isFile(e))e.preventDefault()})
window.addEventListener('drop',e=>{if(!isFile(e))return;e.preventDefault();dragging=0;$('#drop').classList.remove('on');if(!dlg.open&&page!=='templates')attachFiles([...e.dataTransfer.files],e.target.closest('.left')?'files':'chat')})
reset()
