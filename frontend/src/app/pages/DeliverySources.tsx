import { useState } from 'react';
import client from '../api/client';

export type Source = {name: string; text: string; summary: string};
type Props = {
  id: string;
  sources: Source[];
  editable: boolean;
  upload: (source: Pick<Source,'name'|'text'>) => void;
  remove: (name:string) => void;
};

export function DeliverySources({id, sources, editable, upload, remove}: Props) {
  const [hits, setHits] = useState<{ref:string; excerpt:string}[]>();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function read(file:File) {
    setError('');
    if (file.size > 64000) return setError('文件超过 64,000 字节');
    try {
      const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      upload({name:file.name,text});
    } catch {
      setError('无法读取，请使用 UTF-8 文本');
    }
  }
  async function search() {
    setLoading(true);
    setError('');
    try {
      const {data} = await client.post('/delivery/'+id+'/tools',{name:'search_sources',query});
      setHits(data.data);
    } catch {
      setError('检索失败，请重试');
    } finally {
      setLoading(false);
    }
  }
  const button='rounded-md border border-[#d8d2c8] px-3 py-2 text-sm text-[#176453] cursor-pointer';
  return <section className="space-y-3 rounded-2xl border border-[#ded8cd] bg-[#fffefb] p-5">
    <h2 className="font-semibold">项目资料 · {sources.length} / 8</h2>
    {editable && <>
      <p className="text-sm text-[#716b62]">访谈前可导入脱敏的 MD、TXT、SQL、JSON 和 CSV。每份最多 64 KB，CSV 仅保存字段和空值统计。生成时模型可读取摘要与相关片段。</p>
      <input type="file" aria-label="导入项目资料" className="w-full text-sm file:mr-2 file:rounded-md file:bg-[#e5f2ed] file:p-2" disabled={sources.length>=8}
        accept=".md,.txt,.sql,.json,.csv" onChange={e=>{
          const file=e.target.files?.[0];
          e.target.value='';
          if(file) void read(file);
        }}/>
    </>}
    {sources.map(s=><details key={s.name} className="border-t border-black/10 pt-2 text-sm">
      <summary className="cursor-pointer">{s.name}</summary>
      <p className="my-2 whitespace-pre-wrap">{s.summary}</p>
      <div className="max-h-56 overflow-auto">
        {Array.from({length:Math.ceil(Array.from(s.text).length/640)},(_,i)=>
          <div key={i} className="whitespace-pre-wrap break-all">
            <b>#{i+1} </b>{Array.from(s.text).slice(i*640,i*640+720).join('')}
          </div>)}
      </div>
      {editable && <button className={button} onClick={()=>remove(s.name)}>移除资料</button>}
    </details>)}
    {!!sources.length && <form onSubmit={e=>{e.preventDefault();void search()}} className="flex gap-2">
      <input className="w-0 flex-1 rounded-md border border-black/15 p-2 text-sm" aria-label="检索资料" maxLength={200} placeholder="字段或业务术语" value={query} onChange={e=>setQuery(e.target.value)}/>
      <button className={button} disabled={loading}>检索</button>
    </form>}
    {hits?.length===0 && <p>没有匹配片段</p>}
    {hits?.map(h=><details key={h.ref} className="text-sm"><summary>{h.ref}</summary><p className="whitespace-pre-wrap break-all">{h.excerpt}</p></details>)}
    {error && <p role="alert">{error}</p>}
  </section>
}
