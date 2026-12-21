
'use strict';
const $=id=>document.getElementById(id);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>n==null?'—':Number(n).toLocaleString('en-US');
const size=n=>n>=1e9?(n/1e9).toFixed(2)+' GB':n>=1e6?(n/1e6).toFixed(1)+' MB':Math.ceil(n/1e3)+' KB';
const json=x=>typeof x==='string'?x:JSON.stringify(x,null,2);
const models=['550','584','213'], labels={'550':'DS High 192K','584':'DS High 1M','213':'Qwen Base'};
let online=false;
if (!window.TBS || !window.DecompressionStream) {
  document.body.innerHTML='<main class="empty"><h1>未能载入离线索引</h1><p>请完整解压仓库，保留 data 目录，再用新版 Chrome、Edge 或 Safari 打开 index.html。</p></main>';
  throw new Error('Missing catalog or gzip support');
}
const {tasks,example,total}=window.TBS;
const byAid=new Map(),pending=new Map(),cached=new Map();
for(const [index,t] of tasks.entries()){
  t.number=index+1;
  t.wins=models.map(m=>t.runs.some(x=>x.mv===m && x.score));
  t.words=[t.id,t.q,...t.runs.flatMap(x=>[x.aid,x.batch])].join(' ').toLowerCase();
  for(const r of t.runs)byAid.set(r.aid,{t,r});
}
let task,run,pkg,rows=[],idx=0,groupFilter='all',stepFilter='all',filtered=[],revision=0;
let loadedRaw=new Map();
function round(r){return r.rd+(r.fix?' 补验':'')}
function taskList(reveal=false){
  const term=$('search').value.trim().toLowerCase();
  const list=tasks.filter(t=>(/^#?[0-9]+$/.test(term)?t.number===Number(term.replace('#','')):t.words.includes(term))&&(groupFilter==='all'||t.wins.some(Boolean)===(groupFilter==='some')));
  $('count').textContent=`题目 · ${list.length}`;
  $('tasks').innerHTML=list.map(t=>`<button class="task ${task===t?'on':''}" data-task="${esc(t.id)}"><span>${esc(t.id)}</span><span class="dots">${t.wins.map((ok,i)=>`<span title="${labels[models[i]]} ${ok?'通过':'未过'}" class="dot ${ok?'good':''}"></span>`).join('')}</span></button>`).join('')||'<div class="empty">没有匹配的题目</div>';
  if(reveal)$('tasks').querySelector('.on')?.scrollIntoView({block:'center'});
}
function head(){
  $('taskName').textContent=task.id;
  $('taskNumber').textContent='第 '+task.number+' 题';
  document.title=`${task.id} · ${labels[run.mv]} ${round(run)} · TBS`;
  $('platform').href='https://openenv.apexin.net/runs/'+run.aid;
  $('rounds').innerHTML=models.map(m=>{
    const group=task.runs.filter(r=>r.mv===m),pass=group.find(r=>r.score);
    return `<div class="group"><span class="groupLabel">${labels[m]} <small>#${m}</small></span>${group.map(r=>`<button class="round ${r.score?'pass':''} ${r===run?'selected':''}" aria-pressed="${r===run}" title="${esc(r.aid)} · ${r.calls} 次调用 · ${r.score?'通过':'未通过'}" data-aid="${r.aid}">${round(r)}${r.score?' ✓':''}</button>`).join('')}<span class="legend ${pass?'win':''}">${pass?round(pass)+' 通过':group.length===1?'未通过':group.length+' 次均未过'}</span></div>`;
  }).join('');
  $('metrics').innerHTML=`<span class="groupName">${labels[run.mv]} · ${round(run)}</span><span class="score ${run.score?'good':'bad'}">${run.score?'通过':'未通过'} · ${run.score} 分</span><span><b>${fmt(run.calls)}</b> 次调用</span><span><b>${fmt(run.ntools)}</b> 次工具使用</span><span><b>${fmt(run.errs)}</b> 次工具报错</span><span>输出 <b>${fmt(run.out)}</b> tokens</span>${run.trunc?'<span class="bad">末次调用截断</span>':''}`;
}
window.receivePack=async(aid,data)=>{
  const h=pending.get(aid);
  if(!h)return;
  try{
    const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const o=await new Response(stream).json();
    if(o.meta.attempt_id!==aid)throw Error('轨迹编号不一致');
    if(cached.size>=3)cached.delete(cached.keys().next().value);
    cached.set(aid,o);h.resolve(o);
  }catch(e){h.reject(e)}finally{pending.delete(aid)}
};
function loadPack(aid){
  if(cached.has(aid))return Promise.resolve(cached.get(aid));
  if(pending.has(aid))return pending.get(aid).promise;
  let entry={};
  entry.promise=new Promise((resolve,reject)=>{
    entry.resolve=resolve;entry.reject=reject;pending.set(aid,entry);
    const script=document.createElement('script');
    script.src=`data/runs/${aid}.js`;
    script.onload=()=>script.remove();
    script.onerror=()=>{script.remove();pending.delete(aid);reject(Error('缺少本地索引文件'))};
    document.head.appendChild(script);
  });
  return entry.promise;
}
function linkHash(){
  const hash='#'+run.aid+'/'+(idx+1);
  if(location.hash!==hash)history.replaceState(null,'',hash);
}
function route(){
  const [id,num]=location.hash.slice(1).split('/');
  const aid=byAid.has(id)?id:example;
  const ix=num==='last'?byAid.get(aid).r.n-1:Math.max(0,(parseInt(num)||1)-1);
  showRun(aid,ix,true);
}
async function showRun(aid,i=0,reveal=false){
  if(!byAid.has(aid))return;
  const v=++revision;
  ({t:task,r:run}=byAid.get(aid));pkg=null;rows=[];loadedRaw=new Map();
  idx=Math.min(i,run.n-1);
  $('steps').innerHTML='';$('stepName').textContent='正在读取本地索引…';$('content').innerHTML='';
  $('stepCount').textContent='';$('inRun').value='';stepFilter='all';
  head();taskList(reveal);linkHash();
  try{
    const p=await loadPack(aid);
    if(v!==revision)return;
    pkg=p;rows=p.facts.rows;
    for(let j=0;j<rows.length;j++)rows[j].seq=j;
    rebuild(false);showStep(idx);
  }catch(e){
    if(v!==revision)return;
    $('stepName').textContent='未能载入轨迹';
    $('content').innerHTML=`<div class="warn">${esc(e.message)}。请用新版 Chrome 或 Safari 打开，并保持 data 与 index.html 在同一目录。</div>`;
  }
}
function problems(r){
  return [...(r.tool_errors||[]).map(s=>s+' 返回错误'),...(r.invalid_tools||[]).map(s=>s+' 无效调用'),...(r.errors||[]),...(r.response_error?[json(r.response_error)]:[]),...(r.status>=400?['HTTP '+r.status]:[])];
}
function web(r){return r.tool_uses.some(x=>/WebFetch|WebSearch|SearchWeb/i.test(x))||(!r.status&&!r.attempts&&r.stop_reason==null&&pkg.summary.searches.records)}
function toolLabel(r){
  const unique=[...new Set(r.tool_uses)];
  if(unique.length)return unique.join(' · ')+(r.tool_uses.length>unique.length?' ×'+r.tool_uses.length:'');
  if(web(r))return '搜索记录';
  if(r===rows.at(-1)&&r.text)return '最终回复';
  return r.text?'文字回复':r.thinking?'模型思考':r.stop_reason||'调用记录';
}
function detailOf(r){return loadedRaw.get(r.ordinal)||pkg.example?.[r.ordinal]}
function preview(r){
  const tool=detailOf(r)?.blocks.find(b=>b.type==='tool_use');
  return tool?.input?.description||tool?.input?.file_path||r.text||r.thinking||problems(r).join(' · ')||r.stop_reason||'查看记录';
}
function rebuild(choose=true){
  if(!pkg)return;
  const q=$('inRun').value.trim().toLowerCase();
  const matchNum=/^#\d+$/.test(q);
  filtered=rows.filter(r=>{
    if(stepFilter==='err'&&!problems(r).length)return false;
    if(stepFilter==='text'&&!r.text)return false;
    if(stepFilter==='web'&&!web(r))return false;
    if(!q)return true;
    if(matchNum)return r.seq+1===Number(q.slice(1));
    return [toolLabel(r),r.text,r.thinking,problems(r).join(' '),detailOf(r)?json(detailOf(r).blocks):''].some(s=>s&&s.toLowerCase().includes(q));
  });
  $('stepCount').textContent=filtered.length===rows.length?fmt(rows.length):`${fmt(filtered.length)} / ${fmt(rows.length)}`;
  $('stepFilters').querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.type===stepFilter));
  $('steps').innerHTML=filtered.map(r=>`<button class="step ${r.seq===idx?'on':''}" id="s${r.seq}" data-ix="${r.seq}"><span class="num">${String(r.seq+1).padStart(2,'0')}</span><span class="stepText"><span><b>${esc(toolLabel(r))}</b>${problems(r).length?'<em>异常</em>':''}${r.compacted&&!web(r)?' <small>压缩</small>':''}</span><span class="preview">${esc(preview(r).slice(0,105))}</span></span></button>`).join('')||'<div class="empty">没有匹配的步骤</div>';
  if(choose&&filtered.length)showStep(filtered[0].seq);
  else if(choose){$('prev').disabled=$('next').disabled=true;$('stepName').textContent='没有匹配的步骤';$('content').innerHTML='<div class="empty">清空搜索词或切换筛选条件</div>'}
}
function showStep(i){
  if(!rows[i])return;
  idx=i;
  $('steps').querySelector('.on')?.classList.remove('on');
  const el=$('s'+idx);
  if(el){
    el.classList.add('on');
    const view=$('steps'),bounds=view.getBoundingClientRect(),b=el.getBoundingClientRect();
    if(b.top<bounds.top||b.bottom>bounds.bottom)view.scrollTop+=b.top-bounds.top-view.clientHeight/2+b.height/2;
  }
  linkHash();
  const pos=filtered.indexOf(rows[i]);
  $('prev').disabled=pos<=0;$('next').disabled=pos<0||pos===filtered.length-1;
  $('stepName').textContent=`第 ${fmt(idx+1)} 步 · ${toolLabel(rows[idx])}`;
  $('content').scrollTop=0;render();
}
function move(d){const pos=filtered.indexOf(rows[idx]);if(pos!==-1&&filtered[pos+d])showStep(filtered[pos+d].seq)}
function direct(i){if(!pkg)return;$('inRun').value='';stepFilter='all';rebuild(false);showStep(i)}


function pre(text,cls=''){return `<pre class="${cls}">${esc(json(text))}</pre>`}
function expand(label,html,open=false){return `<details ${open?'open':''}><summary>${esc(label)}</summary>${html}</details>`}
function prose(s){return `<div class="copy">${esc(s)}</div>`}
function rawButton(mode,label,n,extra=''){
  return `<button data-raw="${mode}" class="${extra}">${esc(label)} · ${size(n)}</button>`;
}
function fmtIncoming(item){
  const text=Array.isArray(item.content)?item.content.map(x=>x.text||json(x)).join('\n'):json(item.content);
  return pre(text,'result');
}
function commands(raw){
  const arr=raw.blocks.filter(x=>x.type==='tool_use'||x.type==='server_tool_use');
  if(!arr.length)return '';
  const ids=arr.map(tool=>tool.id);
  const next=rows[idx+1];
  const results=next&&detailOf(next)?.incoming.filter(x=>ids.includes(x.tool_use_id));
  return arr.map(tool=>{
    const args=tool.input||{},cmd=args.command;
    const result=results?.find(x=>x.tool_use_id===tool.id);
    return `<h3>工具调用 <span class="chip">${esc(tool.name)}</span></h3>`+
      (args.description?`<p class="toolDesc">${esc(args.description)}</p>`:'')+
      pre(cmd||args,'cmd')+
      (cmd&&Object.keys(args).some(k=>!['command','description'].includes(k))?expand('完整工具参数',pre(args)):'')+
      (result?expand(result.is_error?'工具返回 · 报错':'工具返回',fmtIncoming(result),result.is_error):'');
  }).join('')+(next&&!detailOf(next)&&online?`<div class="rawActions">${rawButton('next','读取下一步返回',next.segBytes)}</div>`:'')+
    (next&&detailOf(next)&&!results.length?'<p class="notice">下一步没有对应工具 ID 的返回。可查看相邻步骤的原始请求。</p>':'');
}
function excerpt(value,len){
  const cut=len>Array.from(value||'').length;
  return cut?`<small>索引节选 · 原文 ${fmt(len)} 字符</small>`:'';
}
function render(){
  const r=rows[idx],raw=detailOf(r);
  const errors=problems(r);
  const sec=(r.ended_at-r.started_at);
  const isLast=idx===rows.length-1;
  const offline='<p class="notice">离线索引包含文字节选和工具名。查看完整输入、输出和命令，请按 README 配置自己的 OSS 权限，再启动本机服务。</p>';
  const converted=raw?.blocks?.length;
  const thinking=(converted&&raw.blocks.filter(x=>x.type==='thinking').map(x=>x.thinking).join('\n\n'))||r.thinking;
  const visible=(converted&&raw.blocks.filter(x=>x.type==='text').map(x=>x.text).join('\n\n'))||r.text||(isLast?pkg.facts.final_text:'');
  const title=(isLast&&r.stop_reason==='end_turn')?'最终回复':'模型回复';
  let h=`<div class="bar"><span>原始序号 <b>${fmt(r.ordinal)}</b></span><span>上下文 <b>${fmt(r.context_tokens)}</b></span><span>输出 <b>${fmt(r.output_tokens)}</b> tokens</span>${r.ended_at&&r.started_at?`<span><b>${sec.toFixed(1)}</b> 秒</span>`:''}<span>${esc(r.stop_reason||'')}</span></div>`;
  if(errors.length)h+=`<div class="warn">${esc(errors.join(' · '))}</div>`;
  if(isLast&&run.trunc)h+=`<div class="warn">原始清单标注末次调用被截断，当前仅显示已记录的内容。</div>`;
  if(isLast&&!visible)h+=`<div class="notice">索引的最后一步没有可见回复。可点「有回复」查看先前的模型输出。</div>`;
  if(!raw&&online)h+=`<div class="rawActions">${rawButton('turn','读取本步原文',r.segBytes,'primary')}<small>从 OSS 加载对应分片</small></div>`;
  if(!raw&&!online)h+=offline;
  if(raw){
    if(raw.incoming.length)h+=expand('本步收到的工具返回 · '+raw.incoming.length+' 条',raw.incoming.map(fmtIncoming).join(''),raw.incoming.some(x=>x.is_error));
    if(raw.error)h+=pre(raw.error);
    if(raw.search)h+=expand('搜索记录',pre(raw.search),true);
  }
  if(visible)h+=`<h3>${title}${excerpt(visible,r.visible_chars)}</h3>${prose(visible)}`;
  if(thinking){
    const cap=excerpt(thinking,r.thinking_chars);
    const text=`<div class="copy think">${esc(thinking)}</div>`;
    if((raw&&thinking.length>700)||visible)h+=expand('模型思考 · '+(cap?'索引节选，原文 ':'')+fmt(r.thinking_chars)+' 字符',text,!raw&&!visible);
    else h+=`<h3>模型思考 ${cap}</h3>${text}`;
  }
  if(raw){
    h+=commands(raw);
    const more=raw.blocks.filter(x=>!['text','thinking','tool_use','server_tool_use'].includes(x.type));
    if(more.length)h+=expand('其他响应内容',pre(more));
    if(!raw.blocks.length&&!raw.search)h+='<div class="notice">未解出内容块。可查看原始响应。</div>';
    if(online)h+=`<div class="rawActions">${rawButton('input','完整请求',r.segBytes)}${rawButton('output','原始响应',r.segBytes)}</div>`;
    else h+='<div class="notice">此样例的 33 步工具输入、返回和模型输出已保存在本机。查看请求原文请按 README 启动本机服务。</div>';
  }else if(r.tool_uses.length)h+=`<h3>工具 <small>索引仅列出工具名</small></h3>`+r.tool_uses.map(t=>`<span class="chip">${esc(t)}</span>`).join(' ');
  if(!raw&&!thinking&&!visible&&!r.tool_uses.length)h+='<p class="notice">此条索引没有文字或工具名。可按原始序号查看分片记录。</p>';
  if(r.compacted&&!web(r))h+='<p class="notice">索引在此步标记了上下文压缩。</p>';
  if(raw&&online)h+=`<div class="muted">${pkg.example?'样例保存在本机':'已解出本次调用'} · 完整请求含历史上下文，原始响应含流式事件。</div>`;
  $('content').innerHTML=h;
}
function popup(title,html){
  $('mtitle').textContent=title;$('mcontent').innerHTML=html;$('mcontent').scrollTop=0;
  if(!$('modal').open)$('modal').showModal();
}
async function readDetail(button){
  if(!online||!pkg)return;
  const mode=button.dataset.raw;
  const i=idx,v=revision;
  const row=rows[mode==='next'?idx+1:idx];
  const text=button.textContent;
  const status=document.createElement('span');status.className='muted';
  button.parentNode.append(status);
  button.disabled=true;button.textContent='正在读取…';
  const top=$('content').scrollTop;
  try{
    const res=await fetch('/api/step',{method:'POST',headers:{'Content-Type':'application/json','X-TBS-Read':'1'},body:JSON.stringify({aid:run.aid,ordinal:row.ordinal,mode:mode==='next'?'turn':mode})});
    if(!res.ok)throw Error(({403:'没有读取权限',404:'未找到该分片',424:'没有找到本机 RAM 配置',502:'读取或校验分片失败',504:'连接超时，请重试'})[res.status]||'读取失败');
    const data=await res.json();
    if(v!==revision)return;
    if(mode==='turn'||mode==='next'){
      if(data.ordinal!==row.ordinal)throw Error('返回的步骤不匹配');
      loadedRaw.set(row.ordinal,data);
      if(i===idx){
        render();
        $('content').scrollTop=top;
        const p=$('s'+row.seq)?.querySelector('.preview');
        if(p)p.textContent=preview(row).slice(0,105);
        if(mode==='next'){
          const result=Array.from($('content').querySelectorAll('details')).find(x=>x.querySelector('summary').textContent.startsWith('工具返回'));
          if(result){result.open=true;result.scrollIntoView({block:'nearest'})}
        }
      }
    }else if(i===idx){
      popup(`${mode==='input'?'完整请求 · cli_request':'原始响应 · cli_response'} · 第 ${i+1} 步`,pre(data.content||'无内容'));
    }
  }catch(e){
    status.textContent=e.message+'。可重试或从 OpenEnv 打开。';
  }finally{button.disabled=false;button.textContent=text}
}
function summary(){
  const count=tasks.length,pass=tasks.filter(t=>t.wins.some(Boolean)).length;
  const rate=n=>`${n} / ${count}　${(100*n/count).toFixed(2)}%`;
  popup('三组结果 · tb_science_web_ae',`<p>共 <b>${count}</b> 题，<b>${pass}</b> 题至少一组通过，<b>${count-pass}</b> 题三组均未通过。${byAid.size} 次运行均为 EV #259 Web。</p>
  <table><thead><tr><th>模型组</th><th>运行次数</th><th>Pass@1</th><th>多轮通过</th></tr></thead><tbody>${models.map((m,i)=>{
    const first=tasks.filter(t=>t.runs.some(x=>x.mv===m&&x.rd==='R1'&&x.score)).length;
    const win=tasks.filter(t=>t.wins[i]).length;
    const n=tasks.reduce((s,t)=>s+t.runs.filter(x=>x.mv===m).length,0);
    return `<tr><td>${labels[m]} · #${m}</td><td>${n}</td><td>${rate(first)}</td><td>${i===2?'仅 R1':rate(win)+' · @'+(7+i)}</td></tr>`;
  }).join('')}</tbody></table>
  <p class="muted">192K 已判停。多轮列按该组任一轮通过统计，每题实际运行次数不同。192K 的 microarch-modeling 和 qsm-reconstruction 各保留一条 R1 补验。</p>
  <h3>三组均未通过的 ${count-pass} 题</h3>
  <div class="actions" id="hardList">${tasks.filter(t=>!t.wins.some(Boolean)).map(t=>`<button data-jump="${t.source}">${esc(t.id)}</button>`).join('')}</div>
  <h3>数据核对</h3><p>清单含 ${fmt(total.calls)} 次调用，包含 4 次重试。索引有 ${fmt(total.events)} 步，含 ${fmt(total.searches)} 条搜索记录。原始清单标记了 ${total.truncations} 次末次调用截断。</p>
  <p class="muted">题包 ${esc(window.TBS.version)}</p>`);
}
function info(){
  if(!pkg)return;
  const m=pkg.meta,f=pkg.facts,s=pkg.summary;
  const rows=[['模型',m.track+' · '+m.model],['评测轮次',round(run)+' · '+(run.score?'通过':'未通过')],['批次',m.batch_name],['batch_id',m.batch_id],['attempt_id',run.aid],['索引步数',fmt(run.n)],['清单调用数',fmt(run.calls)+'（含 '+s.capture_retries.length+' 次重试）'],['模型调用',fmt(s.model_calls)],['搜索记录',fmt(s.searches.records)],['峰值上下文',fmt(f.max_context_tokens)+' tokens'],['末次停止原因',f.last_stop_reason||'无'],['末次调用截断',s.truncated_final_call?'是':'否'],['原始 capture',size(pkg.size)+' · '+fmt(pkg.segments)+' 个分片']];
  popup('运行信息 · '+task.id,`<table>${rows.map(([k,x])=>`<tr><td>${esc(k)}</td><td class="mono">${esc(x)}</td></tr>`).join('')}</table>
  <h3>工具统计</h3><table><tr><th>工具</th><th>调用</th><th>错误</th></tr>${Object.entries(f.tools).map(([k,v])=>`<tr><td>${esc(k)}</td><td>${fmt(v.calls)}</td><td>${fmt(v.errors)}</td></tr>`).join('')}</table>
  ${expand('清单摘要',pre(s))}${expand('OSS 只读路径',[['轨迹索引',m.oss_trajectory_index_uri],['调用清单',m.oss_capture_manifest_uri],['原始分片目录',m.oss_capture_prefix]].map(([k,v])=>`<h3>${k}</h3>${pre(v)}`).join(''))}`);
}


function help(){
  popup('如何看轨迹',`<h3>选题与切换运行</h3><p>在题目搜索框输入 #48 可以定位第 48 题。题名右侧三个圆点依次代表 192K、1M、Qwen。绿点表示该组至少有一次通过，空心表示均未通过。选题后点击 R1、R2 等切换，✓ 表示这次运行通过。补验和原始 R1 分开保留。</p>
  <h3>定位步骤</h3><p>输入 <b>#16</b> 可跳到第 16 步。搜索会查本次运行的索引文字、工具名及已载入的命令。可用 ← → 在当前筛选结果中移动。工具报错标在收到错误的那一步。单次报错不说明最终失分原因。</p>
  <h3>查看原文</h3><p>题面取自同题 1M R1 的首条用户输入。各次调用的完整请求可在本机服务中查看。索引中部分长文本仅有节选，按钮上的大小是读取单个原始分片的预计下载量。工具调用结果通常在下一步请求中，以工具 ID 关联。</p>
  <p>空间细胞注释 1M R1 为离线样例。其他运行可在本机服务中按步读取原文。详见 README。仅读取本机配置对应的 OSS 分片，不会下载容器归档。页面只显示命令和记录，不执行记录中的命令。</p>
  <button class="primary" data-jump="${example}">回到样例 · 空间细胞注释</button>`);
}
$('mode').textContent='离线索引';
async function detectReader(){
  if(location.protocol!=='http:' || location.hostname!=='127.0.0.1')return;
  try {
    const response=await fetch('/api/status',{cache:'no-store'});
    if(!response.ok)return;
    const status=await response.json();
    if(status.version!==window.TBS.version)return;
    online=status.oss===true;
    $('mode').textContent=online?'本机 · 可读原文':'本机 · 未配置 OSS';
    if(online && pkg && filtered.length)render();
  } catch { /* Static hosting also works without the optional reader. */ }
}
$('search').oninput=()=>taskList();
$('search').onkeydown=e=>{if(e.key==='Enter')$('tasks').querySelector('button')?.click()};
$('tasks').onclick=e=>{
  const id=e.target.closest('[data-task]')?.dataset.task;
  if(!id)return;
  const t=tasks.find(x=>x.id===id);
  const q=$('search').value.trim().toLowerCase();
  const r=(q&&q.length>3&&t.runs.find(x=>x.aid.includes(q)||x.batch.includes(q)))||t.runs.find(x=>x.mv===run.mv)||t.runs[0];
  document.body.classList.remove('nav');
  showRun(r.aid);
};
document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{
  groupFilter=b.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(z=>z.classList.toggle('on',z===b));
  taskList(true);
});
$('rounds').onclick=e=>{if(e.target.dataset.aid)showRun(e.target.dataset.aid)};
$('steps').onclick=e=>{
  const b=e.target.closest('[data-ix]');
  if(b){showStep(Number(b.dataset.ix));if(innerWidth<721)$('panel').scrollIntoView()}
};
$('stepFilters').onclick=e=>{if(e.target.dataset.type){stepFilter=e.target.dataset.type;rebuild()}};
$('inRun').oninput=()=>rebuild();
$('prev').onclick=()=>move(-1);$('next').onclick=()=>move(1);
$('first').onclick=()=>direct(0);$('last').onclick=()=>direct(rows.length-1);
$('summary').onclick=summary;$('info').onclick=info;$('help').onclick=help;
$('question').onclick=()=>popup('题面 · '+task.id,`<p class="muted">取自 DS-1214 High 1M · R1 首条用户消息　<button class="link" data-jump="${task.source}">看来源轨迹 ↗</button></p>`+prose(task.q));
$('close').onclick=()=>$('modal').close();
$('modal').onclick=e=>{
  if(e.target===e.currentTarget)$('modal').close();
  if(e.target.dataset.jump){
    $('modal').close();document.body.classList.remove('nav');
    $('search').value='';document.querySelector('[data-filter="all"]').click();
    showRun(e.target.dataset.jump,0,true);
  }
};
$('content').onclick=e=>{if(e.target.dataset.raw)readDetail(e.target)};
$('back').onclick=()=>document.body.classList.toggle('nav');
document.addEventListener('click',e=>{if(!e.target.closest('#side,#back,dialog'))document.body.classList.remove('nav')});
document.addEventListener('keydown',e=>{
  if($('modal').open||e.target.closest('input,textarea')||e.altKey||e.metaKey||e.ctrlKey)return;
  if(e.key==='Escape')document.body.classList.remove('nav');
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowLeft'?-1:1)}
});
window.addEventListener('hashchange',route);
const initialFilter=new URLSearchParams(location.search).get('filter');
if(['none','some'].includes(initialFilter))document.querySelector('[data-filter="'+initialFilter+'"]').click();
route();
detectReader();
