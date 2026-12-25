import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowRight, Download, Loader2, Plus, CheckCircle2 } from 'lucide-react';
import client from '../api/client';
import { DeliveryTools } from './DeliveryTools';
import { DeliveryHandoff } from './DeliveryHandoff';
import { DeliveryDesk, stages, type Summary } from './DeliveryDesk';
import { DeliveryChanges, type ChangeRecord, type ChangeUpdate, type PendingChange } from './DeliveryChanges';
import { ReplayPanel, type Score } from './ReplayPanel';
import { DeliverySources, type Source } from './DeliverySources';

const actions: Record<string,string> = {discover:'生成访谈',plan:'生成计划',confirm:'确认范围',assist:'生成草案',pass:'人工验证通过',fail:'验证失败',accept:'确认交付',reopen:'重新打开'};
type Task = {title:string; implementation:string; acceptance:string};
type Plan = {goal:string; tasks:Task[]};
const DraftStudio=lazy(()=>import('./DraftStudio'));
type Revision={code:string; tests:string; version?:number; origin?:string};
type WorkspaceProps={p:Project;run:Run;busy:boolean;error:string};
type Project = {
  pending_change?:PendingChange;
  changes?:ChangeRecord[];
  iteration?:number; previous_id?:string; next_id?:string;
  sources?:Source[];
  id:string; stage:keyof typeof stages; version:number;
  brief:{title:string; request:string; constraints:string};
  interview?:{story:string; questions:string[]}; answers?:string;
  plan?:Plan; work?:({status:'pending'|'failed'|'passed';history?:Revision[];scores?:Score[];needs_replay?:boolean}&Partial<Revision>)[];
  events:{action:string; at:string; note?:string; index:number|null}[];
};
type Run = (action:string, args?:{index?:number; note?:string; interview?:Project['interview']; plan?:Plan; source?:Pick<Source,'name'|'text'>;revision?:Revision; replay?:{rows:unknown[]}; updates?:ChangeUpdate[]})=>void;
Object.assign(actions,{
  record_interview:'录入访谈',record_plan:'保存人工计划',
  upload:'导入资料',remove:'移除资料',edit:'保存草案',score:'评测实测结果',
  analyze_change:'分析变更影响',propose_change:'手动提案',approve_change:'批准变更',reject_change:'驳回变更',
});

const panel='rounded-2xl border border-[#ded8cd] bg-[#fffefb] p-5 md:p-6 space-y-4';
const input='mt-1.5 w-full rounded-lg border border-[#d8d2c8] bg-white px-3 py-2.5 text-sm font-normal outline-none focus:border-[#207362] focus:ring-2 focus:ring-[#207362]/15';
const primary='inline-flex items-center justify-center gap-2 rounded-lg bg-[#176453] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#114b40] disabled:opacity-50 cursor-pointer';
const secondary='inline-flex items-center gap-2 rounded-lg border border-[#d8d2c8] bg-white px-3 py-2 text-sm hover:border-[#176453] disabled:opacity-50 cursor-pointer';
const muted='text-sm leading-6 text-[#716b62] whitespace-pre-wrap';

function download(p:Project) {
  const lines=['# '+p.brief.title, stages[p.stage], '## 客户需求',p.brief.request,p.brief.constraints,
    p.interview?.story, ...(p.interview?.questions || []),p.answers,'## 迭代目标',p.plan?.goal];
  if(p.sources?.length) lines.push('## 项目资料', ...p.sources.map(s=>s.name+' · '+s.summary));
  p.plan?.tasks.forEach((t,i)=>{
    const w=p.work?.[i];
    lines.push('### '+(i+1)+'. '+t.title,t.implementation,'验收条件 · '+t.acceptance);
    if(w?.code) lines.push('#### 开发草案（未自动执行）',w.code,'#### 测试草案',w.tests);
    w?.scores?.forEach(s=>lines.push('实测 v'+s.version+' · '+s.passed+'/'+s.total+' 通过 · P95 '+s.p95+' ms · '+s.tokens+' tokens · 失败 '+(s.failed.join('、')||'无')));
    if(w?.needs_replay) lines.push('当前版本待重新评测');
  });
  if(p.pending_change) lines.push('## 待评审变更（尚未生效）',p.pending_change.request);
  if(p.changes?.length) lines.push('## 需求变更记录');
  for(const change of p.changes || []) {
    lines.push('### v'+change.version+' · '+(change.decision==='approved'?'已批准':'已驳回'),
      change.at, '变更要求 · '+change.request, '决策意见 · '+change.note);
    for(const {index,before,after} of change.updates) {
      lines.push('#### 任务 '+(index+1)+' · '+p.plan!.tasks[index].title);
      if(before.implementation!==after.implementation) lines.push('原实现路径 · '+before.implementation,'新实现路径 · '+after.implementation);
      if(before.acceptance!==after.acceptance) lines.push('原验收条件 · '+before.acceptance,'新验收条件 · '+after.acceptance);
    }
  }
  lines.push('## 操作与人工验证记录');
  p.events.forEach(e=>lines.push([e.at, e.index===null?'':'任务 '+(e.index+1), actions[e.action],e.note].filter(Boolean).join(' · ')));
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([lines.filter(Boolean).join('\n\n')],{type:'text/markdown'}));
  link.download='delivery-v'+p.version+'.md';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

function InterviewNotes({run}:{run:Run}) {
  const [story,setStory]=useState('');
  const [text,setText]=useState('');
  const questions=text.split('\n').map(q=>q.trim()).filter(Boolean);
  const invalid=questions.length>5 || questions.some(q=>Array.from(q).length>2000);
  return <details className="border-t border-black/10 pt-4">
    <summary className="cursor-pointer font-semibold text-[#176453]">手动录入访谈</summary>
    <form className="mt-3 space-y-3" onSubmit={e=>{
      e.preventDefault();
      run('record_interview',{interview:{story:story.trim(),questions}});
    }}>
      <p className={muted}>已有访谈纪要时，可直接录入并手动制定计划。手动操作不调用模型。</p>
      <label className="block">用户故事<textarea className={input} required rows={3} maxLength={2000}
        placeholder="谁在什么场景下要完成什么目标？" value={story} onChange={e=>setStory(e.target.value)}/></label>
      <label className="block">访谈问题<textarea className={input} required rows={4} maxLength={10004}
        placeholder="每行一个问题，最多 5 个" value={text} onChange={e=>setText(e.target.value)}/></label>
      {invalid && <p className="text-sm text-red-700" role="alert">最多填写 5 个问题，每个不超过 2000 字。</p>}
      <button className={secondary} disabled={!story.trim()||!questions.length||invalid}>保存访谈</button>
    </form>
  </details>
}

function Planner({plan,run,answer,review=false,savedAnswer}:{plan:Plan; run:Run; answer:string; review?:boolean; savedAnswer?:string}) {
  const [draft,set]=useState(plan);
  const changed=review && answer.trim()!==savedAnswer;
  const valid=draft.goal.trim() && draft.tasks.every(t=>Object.values(t).every(v=>v.trim()));
  return <form className={panel} onSubmit={e=>{
    e.preventDefault();
    if(!review) run('record_plan',{plan:draft,note:answer});
    else run('confirm',{plan:draft,note:changed?answer:undefined});
  }}>
    <h2 className="text-xl font-semibold">{review?'确认本轮迭代范围':'手动制定迭代计划'}</h2>
    {changed && <p className="text-sm text-amber-800">客户答复已修改。请核对任务，确认范围时将一并保存新答复。</p>}
    <label className="block">迭代目标<textarea className={input} required maxLength={2000} value={draft.goal} onChange={e=>set({...draft,goal:e.target.value})}/></label>
    {draft.tasks.map((t,i)=><section key={i} className="space-y-3 border-t border-black/10 pt-4">
      <div className="flex items-center justify-between"><strong>任务 {i+1}</strong>
        <button type="button" className={secondary} disabled={draft.tasks.length===1} onClick={()=>set({...draft,tasks:draft.tasks.filter((_,j)=>j!==i)})}>移出本轮</button>
      </div>
      {(['title','implementation','acceptance'] as const).map(k=><label key={k} className="block text-sm">
        {{title:'任务名称',implementation:'实现路径',acceptance:'验收条件'}[k]}
        <textarea className={input} required maxLength={k==='title'?200:2000} rows={k==='title'?1:3} value={t[k]}
          onChange={e=>set({...draft,tasks:draft.tasks.map((v,j)=>i===j?{...v,[k]:e.target.value}:v)})}/>
      </label>)}
    </section>)}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={secondary} disabled={draft.tasks.length>=8} onClick={()=>set({...draft,tasks:[...draft.tasks,{title:'',implementation:'',acceptance:''}]})}><Plus size={16}/>添加任务</button>
      <button className={primary} disabled={!valid||!answer.trim()}>{review?'确认范围并开始开发':'保存计划并复核'}</button>
    </div>
  </form>
}

function Board({p,run,busy,error}:WorkspaceProps) {
  const [studio,openStudio]=useState(false);
  useEffect(()=>openStudio(false),[p.version]);
  const [i,select]=useState(()=>{
    const work=p.work!;
    const failed=work.findIndex(w=>w.status==='failed'||w.needs_replay);
    return failed>=0?failed:Math.max(0,work.findIndex(w=>w.status==='pending'));
  });
  const [records,write]=useState<Record<string,string>>({});
  const [feedback,setFeedback]=useState('');
  const plan=p.plan!, work=p.work!, task=plan.tasks[i], w=work[i], passed=w.status==='passed';
  const locked=!!p.pending_change||p.stage==='done';
  const recordKey=i+'-'+p.events.filter(e=>e.index===i && e.note).length;
  const note=records[recordKey]||'';
  function record(action:string) {run(action,{index:i,note})}
  return <>
    <section className={panel}>
      <div className="flex flex-wrap justify-between gap-2"><b>迭代目标</b><span className="text-sm text-[#176453]">{work.filter(v=>v.status==='passed').length} / {work.length} 已通过</span></div>
      <p>{plan.goal}</p>
      <div className="grid gap-2">
        {plan.tasks.map((t,j)=><button key={j} aria-pressed={i===j} onClick={()=>select(j)}
          className={'flex items-center justify-between gap-3 rounded-lg border px-3 py-3 text-left text-sm cursor-pointer '+(i===j?'border-[#207362] bg-[#edf6f1]':'border-black/10')}>
          <span>{j+1}. {t.title}</span>
          <span className={'shrink-0 '+(work[j].status==='failed'?'text-red-700':'text-[#176453]')}>{work[j].needs_replay && work[j].status==='pending'?'待重测':{passed:'已通过',pending:'待验证',failed:'待修复'}[work[j].status]}</span>
        </button>)}
      </div>
    </section>
    <DeliveryChanges project={p} run={run} busy={busy}/>
    <section className={panel}>
      <h2 className="text-xl font-semibold">{task.title}</h2>
      <p className={muted}>{task.implementation}</p>
      <div className="rounded-lg bg-[#f6f3ec] p-4 whitespace-pre-wrap"><b>验收条件</b><p className="mt-1">{task.acceptance}</p></div>
      {!locked && !passed && <button className={secondary} onClick={()=>run('assist',{index:i})}>{w.code?'重新生成并替换草案':'生成代码与测试草案'}</button>}
      {(w.code||(!locked&&!passed)) && <button className={secondary} onClick={()=>openStudio(true)}>{passed||locked?'对比历史草案':'编辑与对比草案'}</button>}
      {studio && <Suspense fallback={<p>加载本地编辑器…</p>}><DraftStudio current={{code:w.code||'',tests:w.tests||''}} history={w.history||[]} readOnly={passed||locked} busy={busy} error={error} close={()=>openStudio(false)} save={revision=>run('edit',{index:i,revision})}/></Suspense>}
      {w.code && <><p className={muted}>{w.origin==='edit'?'工程师编辑':'模型生成'} · 平台未执行草案。请在独立环境中验证。</p>
        {['开发工程师','测试工程师'].map((role,j)=><details key={role} open>
          <summary className="cursor-pointer font-semibold">{role}</summary>
          <pre className="mt-3 whitespace-pre-wrap break-all rounded-xl bg-[#202723] p-4 text-sm leading-6 text-[#eef4ed]">{j?w.tests:w.code}</pre>
        </details>)}</>}
      <ReplayPanel key={i} scores={w.scores||[]} stale={!!w.needs_replay} locked={passed||locked} submit={rows=>run('score',{index:i,replay:{rows}})}/>
      {p.events.filter(e=>e.index===i && e.note).map(e=><p key={e.at} className={muted}>{actions[e.action]} · {e.note}</p>)}
      {!locked && <div key={p.events.length}>
        <label>{passed?'重新打开原因':'人工验证记录'}<textarea maxLength={2000} className={input} value={note} placeholder={passed?'需要补充哪些验证？':'记录测试命令、实际结果或失败日志，请先脱敏'} onChange={e=>write({...records,[recordKey]:e.target.value})}/></label>
        <div className="mt-3 flex flex-wrap gap-2">
          {passed?<button className={secondary} disabled={!note.trim()} onClick={()=>record('reopen')}>重新打开任务</button>:<>
            <button className={primary} disabled={!note.trim()||w.needs_replay||!!w.scores?.[w.scores.length-1]?.failed.length} onClick={()=>record('pass')}>记录通过</button>
            <button className={secondary} disabled={!note.trim()} onClick={()=>record('fail')}>记录失败</button>
          </>}
        </div>
      </div>}
    </section>
    {p.stage==='verify' && !locked && <section className={panel}>
      <label>验收意见与迭代复盘<textarea className={input} maxLength={2000} value={feedback} onChange={e=>setFeedback(e.target.value)}/></label>
      <button className={primary} disabled={!feedback.trim()} onClick={()=>run('accept',{note:feedback})}>确认交付并归档</button>
    </section>}
  </>
}

function Workspace({p,run,busy,error}:WorkspaceProps) {
  const [answer,set]=useState(p.answers||'');
  const [manual,setManual]=useState(false);
  const recorded=p.events.some(event=>event.action==='record_interview');
  return <>
    <div className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-3xl font-semibold">{p.brief.title}</h1>
      {p.previous_id && <Link className="text-sm text-[#176453] underline" to={'/delivery/'+p.previous_id}>第 {p.iteration} 轮 · 查看上一轮</Link>}
      <button className={secondary} onClick={()=>download(p)}><Download size={16}/>导出 Markdown</button>
    </div>
    <ol className="flex flex-wrap gap-2 text-xs">
      {Object.entries(stages).map(([k,s],i)=><li key={k} className={'rounded-md px-3 py-2 '+(p.stage===k?'bg-[#176453] text-white':'bg-[#eae5da]')}>{i+1}　{s}</li>)}
    </ol>
    {p.stage==='done' && <div className="rounded-xl bg-[#d9eee2] p-5"><CheckCircle2 className="mb-2"/>已确认交付 · {p.events[p.events.length-1].note}</div>}
    {p.stage==='done' && <DeliveryHandoff project={p}/>}
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-5">
        {p.stage==='new' && <section className={panel}><h2 className="text-xl font-semibold">准备客户访谈</h2>
          <p>{p.brief.request}</p><p className={muted}>{p.brief.constraints}</p>
          <button className={primary} onClick={()=>run('discover')}>生成澄清问题 <ArrowRight size={16}/></button>
          <InterviewNotes run={run}/></section>}
        {p.interview && !p.work && <details className={panel} open={p.stage==='clarify'}>
          <summary className="cursor-pointer font-semibold">{recorded?'人工录入':'业务分析师'} · 需求访谈</summary>
          <p>{p.interview.story}</p>
          {p.interview.questions.map((q,i)=><p key={i} className={muted}>{i+1}. {q}</p>)}
          <label className="block">客户答复与范围补充<textarea className={input} rows={5} value={answer} maxLength={2000} onChange={e=>set(e.target.value)}/></label>
          <div className="flex flex-wrap gap-2">
            <button className={primary} disabled={!answer.trim()} onClick={()=>run('plan',{note:answer})}>{p.plan?'重新规划并覆盖草案':'生成迭代计划'}</button>
            {!p.plan && <button className={secondary} aria-expanded={manual} onClick={()=>setManual(!manual)}>
              {manual?'收起手动计划':'手动制定计划'}
            </button>}
          </div>
        </details>}
        {p.stage==='clarify' && <div hidden={!manual}>
          <Planner answer={answer} plan={{goal:'',tasks:[{title:'',implementation:'',acceptance:''}]}} run={run}/>
        </div>}
        {p.plan && !p.work && <Planner key={p.version} plan={p.plan} run={run} review answer={answer} savedAnswer={p.answers}/>}
        {p.work && <Board key={p.changes?.length??0} p={p} run={run} busy={busy} error={error}/>}
      </div>
      <aside className="space-y-5">
        <DeliveryTools key={p.version} id={p.id}/>
        {(p.stage==='new'||!!p.sources?.length) && <DeliverySources key={JSON.stringify(p.sources?.map(s=>s.name))} id={p.id} sources={p.sources||[]} editable={p.stage==='new'} upload={source=>run('upload',{source})} remove={note=>run('remove',{note})}/>}
        {p.interview && <section className={panel}><h2 className="font-semibold">客户原话</h2><p>{p.brief.request}</p><p className={muted}>{p.brief.constraints}</p><p className={muted}>{p.answers}</p></section>}
        <section className={panel}><h2 className="font-semibold">项目动态</h2>
          {p.events.slice().reverse().map(e=><div key={e.at} className="border-l-2 border-[#95bbae] pl-3 text-sm">{e.index!==null?'任务 '+(e.index+1)+' · ':''}{actions[e.action]}
            <div className="text-xs text-[#786e60]">{new Date(e.at).toLocaleString()}</div></div>)}
          <p className={muted}>创建项目</p>
        </section>
      </aside>
    </div>
  </>
}

export function Delivery(){
  const {id}=useParams();
  return <DeliveryPage key={id||'list'} id={id}/>
}

function DeliveryPage({id}:{id?:string}){
  const navigate=useNavigate();
  const [projects,list]=useState<Summary[]>([]);
  const [p,update]=useState<Project>();
  const [busy,wait]=useState('正在加载');
  const [error,report]=useState('');
  const path=id?'/delivery/'+id:'/delivery';
  async function request(label:string,fn:()=>Promise<void>){
    wait(label);report('');
    try {await fn()}
    catch(e:any){
      const detail=e.response?.data?.detail;
      report(typeof detail==='string'?detail:e.response?.status===422?'请检查必填项、空白内容和长度。':'请求失败，请检查连接并刷新项目。')
    } finally {wait('')}
  }
  useEffect(()=>{
    void request('正在加载',async()=>{
      const {data}=await client.get(path);
      if(id) update(data.data); else list(data.data);
    })
  },[path]);
  const run:Run=(action,args)=>void request(actions[action],async()=>{
    const {data}=await client.post(path+'/actions',{version:p!.version,action,...args},{timeout:100000});
    update(data.data);
  });
  return <div className="mx-auto max-w-6xl space-y-6 break-words p-4 text-[#24251f] sm:p-8 lg:p-10">
    <Link to="/delivery" className="text-sm font-semibold tracking-wide text-[#176453]">FDE　/　交付项目 {id && '　返回列表'}</Link>
    {(busy||error) && <div role="status" className="sticky top-2 z-10 flex items-center gap-2 rounded-lg border bg-white p-4 text-sm shadow-sm">
      {busy?<><Loader2 className="animate-spin" size={16}/>{busy}…</>:<><span className="text-red-700">{error}</span><button className={secondary} onClick={()=>location.reload()}>刷新</button></>}
    </div>}
    <fieldset className="min-w-0 space-y-6" disabled={!!busy}>
      {id?p && <Workspace p={p} run={run} busy={!!busy} error={error}/>:
        <DeliveryDesk projects={projects} busy={!!busy} error={error} create={brief=>void request('正在创建',async()=>{
          const {data}=await client.post(path,brief);
          navigate(path+'/'+data.data.id);
        })}/>}
    </fieldset>
  </div>
}
