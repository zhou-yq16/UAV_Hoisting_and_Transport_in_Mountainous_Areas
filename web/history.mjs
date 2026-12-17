import {seriesCsv,sessionJson,downloadText} from './core/export.mjs';
import {FORMAT_VERSION,restoreRecord} from './core/record.mjs';
import {surface} from './core/terrain.mjs';

const BLOCK=256, series=['samples','events','controls'];
function json(value){
  return JSON.stringify(value,(_,v)=>{
    if(typeof v==='number'&&!Number.isFinite(v))throw Error('数据中有非有限数值，无法保存');
    return ArrayBuffer.isView(v)?Array.from(v):v;
  });
}
async function hash(text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
async function request(path='',method='GET',body){
  let response;
  try{
    response=await fetch('/api/history'+path,{method,body,headers:body?{'Content-Type':'application/json'}:{}});
  }catch{throw Error('无法连接本机历史库，请检查服务后重试');}
  if(!response.ok){
    const detail=await response.json().catch(()=>null);
    throw Error(detail?.error||`历史请求失败 (${response.status})`);
  }
  return path.endsWith('/grid')&&method==='GET'?response.text():response.json();
}

export async function saveFlight({record,grid},progress=()=>{}){
  if(!record||!grid)throw Error('请先开始仿真');
  if(record.readOnly)throw Error('历史记录已保存，仅可回放');
  if(!(grid.patches instanceof Map)||!grid.pads?.length)throw Error('当前记录缺少整平地形');
  const {formatVersion,modelVersion,scenario,ticks,latest,peaks}=record;
  const counts=Object.fromEntries(series.map(key=>[key,record[key].length]));
  const terrain=json({...grid,patches:[...grid.patches]});
  const terrainHash=await hash(terrain);
  const {id}=await request('','POST',json({formatVersion,modelVersion,scenario,ticks,latest,peaks,
    counts,terrainHash,terrainCode:grid.code}));
  try{
    await request(`/${id}/grid`,'PUT',terrain);
    for(const key of series){
      for(let i=0;i<counts[key];i+=BLOCK){
        const end=Math.min(i+BLOCK,counts[key]);
        if(key==='samples')progress(`保存采样帧 ${end} / ${counts[key]}`);
        await request(`/${id}/${key}/${i/BLOCK}`,'PUT',json(record[key].slice(i,end)));
      }
    }
    if(ticks!==record.ticks)throw Error('保存期间仿真已推进，请暂停后重试');
    progress('正在校验记录…');
    await request(`/${id}/commit`,'POST');
    return id;
  }catch(error){
    await request(`/${id}/pending`,'DELETE').catch(()=>{});
    throw error;
  }
}

export async function listFlights(){return request();}

export async function loadFlight(id,progress=()=>{}){
  const data=await request(`/${id}`);
  if(![1,FORMAT_VERSION].includes(data.formatVersion))throw Error('历史记录格式版本不兼容');
  const raw=await request(`/${id}/grid`);
  if(await hash(raw)!==data.terrainHash)throw Error('历史地形校验失败');
  const grid=JSON.parse(raw);
  grid.patches=new Map(grid.patches);
  if(grid.code!==data.terrainCode||grid.pads.some(p=>{
    const pad=data.scenario.pads.find(q=>q.id===p.id);
    return !pad||p.x!==pad.x||p.y!==pad.y||p.z!==pad.z||
      !(Math.abs(surface(grid,p.x,p.y)?.z-p.z)<1e-6);
  }))throw Error('历史地形与平台不匹配');
  for(const key of series){
    const rows=data[key]=[], count=data.counts[key];
    for(let i=0;i<count;i+=BLOCK){
      const block=await request(`/${id}/${key}/${i/BLOCK}`);
      if(block.length!==Math.min(BLOCK,count-i))throw Error('历史分块不完整');
      rows.push(...block);
      if(key==='samples')progress(`读取采样帧 ${rows.length} / ${count}`);
    }
  }
  return {record:restoreRecord(data),grid};
}

const style=`
#historyDialog{width:min(870px,94vw);padding:22px 24px;color:var(--ink,#1b3536);border:0;border-radius:14px}
#historyDialog .hist-head,#historyDialog form,#historyDialog article{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
#historyDialog .hist-head{justify-content:space-between;margin-bottom:16px}
#historyDialog h2{font-size:18px}
#historyDialog button{font-size:14px;padding:7px 12px;border:1px solid var(--line,#e1e7e5);border-radius:7px}
#historyDialog button:disabled{opacity:.55;cursor:default}
#historyDialog form{background:#f4f8f6;padding:12px;border-radius:8px;gap:10px}
#historyDialog input,#historyDialog select{height:34px;padding:0 6px;border:1px solid #d5e0dc;border-radius:6px;background:white;font-size:13px}
#historyDialog input[type=search]{flex:1;min-width:145px;cursor:text}
#historyDialog label{gap:5px;font-size:13px}
#historyDialog article{border-top:1px solid var(--line,#e1e7e5);padding:14px 0;gap:10px}
#historyDialog article div{flex:1;min-width:220px;line-height:1.75;overflow-wrap:anywhere}
#historyDialog small{display:block;color:var(--dim,#647574);font-size:13px}
#historyDialog [role=status]{padding:14px 0;font-size:13px;color:var(--green,#116759)}
#historyDialog .danger,#historyDialog [role=status].danger{color:#aa3e22}
#historyDialog .hist-list{max-height:49dvh;overflow:auto;scrollbar-gutter:stable}
`;
const cargo={box:'箱体',beam:'长梁'};
function day(date){
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
}
function padText(p){return `${p.id} (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`;}

export function installHistory({getSession,pause,open,loadScenario}){
  const css=document.createElement('style');css.textContent=style;document.head.append(css);
  const dialog=document.createElement('dialog');
  dialog.id='historyDialog';dialog.setAttribute('aria-labelledby','historyTitle');
  dialog.innerHTML=`<div class="hist-head"><h2 id="historyTitle">本机历史记录</h2><button type="button">关闭</button></div>
    <form><label>从<input name="from" type="date"></label><label>至<input name="to" type="date"></label>
    <select name="kind" aria-label="载荷类型"><option value="">全部载荷</option><option value="box">箱体</option><option value="beam">长梁</option></select>
    <select name="result" aria-label="任务结果"><option value="">全部结果</option><option>完成</option><option>危险工况</option><option>未完成</option><option>失败</option></select>
    <input type="search" name="q" placeholder="地形、A/B 坐标、质量" aria-label="搜索地形、A/B 坐标、质量"><button type="reset">重置</button></form>
    <div role="status" aria-live="polite"></div><div class="hist-list"></div>`;
  document.body.append(dialog);
  const form=dialog.querySelector('form'),close=dialog.querySelector('button');
  const status=dialog.querySelector('[role=status]'),list=dialog.querySelector('.hist-list');
  let rows=[],busy=false;
  function message(text,error=false){status.textContent=text;status.classList.toggle('danger',error);}
  function draw(){
    list.replaceChildren();
    const {from,to,kind,result,q}=Object.fromEntries(new FormData(form));
    const terms=q.toLowerCase().trim().split(/[,，\s]+/);
    for(const row of rows){
      const date=new Date(row.savedAt),stamp=day(date);
      const status=row.task==='auto'?`自动 · ${row.result}`:row.result;
      const title=row.error?`损坏记录 · ${row.id}`:`${stamp} ${date.toTimeString().slice(0,8)}　${cargo[row.kind]??'未知载荷'} ${row.mass} kg　${status} · ${row.duration.toFixed(2)} s`;
      const detail=row.error?row.error:`${row.terrain}　${row.pads.map(padText).join(' → ')}　局部坐标 m`;
      if((from&&stamp<from)||(to&&stamp>to)||(kind&&row.kind!==kind)||(result&&result!==row.result)||
         !terms.every(t=>(title+' '+detail+' '+(row.modelVersion??'')).toLowerCase().includes(t)))continue;
      const article=document.createElement('article'),description=document.createElement('div');
      const small=document.createElement('small');small.textContent=detail;
      description.textContent=title;description.append(small);article.append(description);
      const show=document.createElement('button');show.textContent='打开';show.className='primary';
      show.disabled=!!row.error;
      show.onclick=()=>run('正在读取历史…',async()=>{
        const session=await loadFlight(row.id,message);
        await open(session);dialog.close();
      });
      const remove=document.createElement('button');remove.textContent='删除';remove.className='danger';
      remove.onclick=()=>{
        if(!confirm(`删除这条本机历史记录？此操作无法撤销。\n${title}`))return;
        run('正在删除…',async()=>{
          await request(`/${row.id}`,'DELETE');rows=rows.filter(r=>r!==row);draw();
        });
      };
      const exportCsv=document.createElement('button');exportCsv.textContent='导出 CSV';exportCsv.disabled=!!row.error;
      exportCsv.onclick=()=>run('正在准备 CSV…',async()=>{
        const {record}=await loadFlight(row.id,message);
        const stamp=new Date(row.savedAt).toISOString().replaceAll(':','-');
        downloadText(`uav-flight-${stamp}.csv`,seriesCsv(record),'text/csv;charset=utf-8');
      });
      const exportJson=document.createElement('button');exportJson.textContent='导出 JSON';exportJson.disabled=!!row.error;
      exportJson.onclick=()=>run('正在准备完整记录…',async()=>{
        const session=await loadFlight(row.id,message);
        const stamp=new Date(row.savedAt).toISOString().replaceAll(':','-');
        downloadText(`uav-flight-${stamp}.json`,sessionJson(session),'application/json;charset=utf-8');
      });
      const configure=document.createElement('button');configure.textContent='以此工况新建';configure.disabled=!!row.error||!loadScenario;configure.onclick=()=>run('正在载入工况…',async()=>{const session=await loadFlight(row.id,message);await loadScenario(session);dialog.close();});
      article.append(show,configure,exportCsv,exportJson,remove);list.append(article);
    }
    message(rows.length?`共 ${list.childElementCount} 条`:'暂无记录。飞行后可保存到本机。');
  }
  async function run(label,action){
    if(busy)return;
    busy=true;close.disabled=form.inert=list.inert=true;message(label);
    try{await action();}catch(e){message(e.message,true);}
    finally{busy=false;close.disabled=form.inert=list.inert=false;}
  }
  close.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  form.oninput=draw;form.onreset=()=>queueMicrotask(()=>{if(!busy)draw();});form.onsubmit=e=>e.preventDefault();
  function launch(save){
    pause();form.reset();rows=[];list.replaceChildren();dialog.showModal();
    run(save?'正在保存…':'正在读取历史…',async()=>{
      if(save){
        const session=getSession();
        if(!session?.record)throw Error('请先开始仿真');
        await saveFlight(session,message);
      }
      rows=await request();draw();
      if(save)message('已保存到本机。关闭后可继续当前飞行。');
    });
  }
  document.getElementById('history').onclick=()=>launch(false);
  document.getElementById('saveFlight').onclick=()=>launch(true);
}
