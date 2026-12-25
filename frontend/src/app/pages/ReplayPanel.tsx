import {useState} from 'react';

export type Score={version:number; passed:number; total:number; failed:string[]; p95:number; tokens:number};
type Props={scores:Score[]; stale:boolean; locked:boolean; submit:(rows:unknown[])=>void};

export function ReplayPanel({scores,stale,locked,submit}:Props){
  const [error,setError]=useState('');
  async function read(file:File) {
    setError('');
    try {
      if(file.size>500000) throw Error();
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      const rows=text.trim().split(/\r?\n/).map(line=>JSON.parse(line));
      if(rows.length>100 || rows.some(r=>!r||!r.id||typeof r.expected!=='string'||typeof r.actual!=='string'
        ||!Number.isInteger(r.latency_ms)||!Number.isInteger(r.tokens))) throw Error();
      submit(rows);
    } catch {
      setError('请检查 JSONL 格式和字段。最多 100 条、500 KB。');
    }
  }
  return <details className="rounded-xl border border-black/10 p-4 text-sm" open={scores.length>0}>
    <summary className="cursor-pointer font-semibold">实测结果评测{stale?' · 需重新评测':''}</summary>
    {!locked && <>
      <p className="my-3">导入脱敏 JSONL，每行一个实测样例。首次导入锁定 ID 和预期值，后续须全量重测并逐字匹配才能记录通过。平台不执行代码。</p>
      <code className="block break-all rounded-lg bg-[#f6f3ec] p-3">{JSON.stringify({id:'case-1',expected:'已发货',actual:'已发货',latency_ms:120,tokens:80})}</code>
      <input className="my-3 w-full file:mr-2 file:rounded-md file:bg-[#e5f2ed] file:p-2" aria-label="导入实测结果" type="file" accept=".jsonl,.ndjson" onChange={e=>{
        const file=e.target.files?.[0];e.target.value='';if(file) void read(file);
      }}/>
    </>}
    {error && <p role="alert">{error}</p>}
    {scores.slice().reverse().map(s=><div key={s.version} className="mt-3 border-t border-black/10 pt-3">
      <strong>v{s.version} · {s.passed}/{s.total} 通过</strong> · P95 {s.p95} ms · {s.tokens} tokens
      {!!s.failed.length && <p className="text-red-700">失败样例 · {s.failed.join('、')}</p>}
    </div>)}
    {!scores.length && locked && <p>仅人工验证</p>}
  </details>
}
