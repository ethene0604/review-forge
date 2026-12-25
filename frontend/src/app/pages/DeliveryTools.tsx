import {useState} from 'react';
import client from '../api/client';

const labels = {
  source_catalog:'资料目录',
  search_sources:'资料检索',
  acceptance_matrix:'验收矩阵',
};
type Log = {at:string; name:keyof typeof labels; count:number; version:number};
type Row = {name?:string; title?:string; summary?:string; acceptance?:string; status?:string};

export function DeliveryTools({id}:{id:string}) {
  const [logs,setLogs]=useState<Log[]>([]);
  const [rows,show]=useState<Row[]>();
  const [status,setStatus]=useState('');
  async function load(name?:keyof typeof labels){
    setStatus('读取中…');
    try {
      const path='/delivery/'+id;
      if(name) show((await client.post(path+'/tools',{name})).data.data);
      setLogs((await client.get(path+'/tool-runs')).data.data);
      setStatus('');
    } catch {
      setStatus('工具读取失败，请检查数据库迁移与登录状态');
    }
  }
  return <details className="rounded-2xl border border-[#ded8cd] bg-[#fffefb] p-5 text-sm">
    <summary className="cursor-pointer font-semibold">只读工具与调用记录</summary>
    <div className="mt-3 flex flex-wrap gap-2">
      {(['source_catalog','acceptance_matrix','logs'] as const).map(key=>
        <button key={key} className="cursor-pointer rounded-lg bg-[#e5f2ed] px-3 py-2 text-[#176453]" disabled={status==='读取中…'}
          onClick={()=>void load(key==='logs'?undefined:key)}>{key==='logs'?'刷新记录':labels[key]}</button>)}
    </div>
    <p role="status">{status}</p>
    {rows?.length===0 && <p className="mt-2">暂无可用数据</p>}
    {rows?.map((r,i)=><div className="mt-3 whitespace-pre-wrap" key={i}>
      <b>{r.name||r.title}</b>
      <p>{r.summary||r.acceptance}</p>
      {r.status && <span>{{pending:'待验证',passed:'已通过',failed:'待修复',draft:'待确认'}[r.status]}</span>}
    </div>)}
    <p className="mt-4 text-xs text-[#716b62]">最近 25 次工具请求 · 仅记录元数据</p>
    {logs.map((log,i)=><p key={i} className="mt-2 border-t border-black/10 pt-2">
      {labels[log.name]} · {log.count} 条 · v{log.version}<br/>
      <span className="text-xs">{new Date(log.at).toLocaleString()}</span>
    </p>)}
  </details>
}
