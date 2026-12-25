import {useState} from 'react';
import {Link, useNavigate} from 'react-router';
import client from '../api/client';

type Archive={
  id:string;
  next_id?:string;
  iteration?:number;
  brief:{title:string; constraints:string};
};

export function DeliveryHandoff({project}:{project:Archive}){
  const navigate=useNavigate();
  const [request,setRequest]=useState('');
  const [title,setTitle]=useState(project.brief.title);
  const [constraints,setConstraints]=useState(project.brief.constraints);
  const [busy,wait]=useState(false);
  const [error,report]=useState('');
  const path='/delivery/'+project.id;
  const button='inline-block cursor-pointer rounded-lg bg-[#176453] px-4 py-2 text-sm text-white disabled:opacity-50';
  const input='mt-1 block w-full rounded-lg border border-black/15 p-2';
  async function submit(action:'download'|'next'){
    wait(true);
    report('');
    try{
      if(action==='next'){
        const {data}=await client.post(path+'/next',{title,constraints,request});
        navigate('/delivery/'+data.data.id);
      }else{
        const {data}=await client.get(path+'/bundle',{responseType:'blob'});
        const a=document.createElement('a');
        a.download='delivery-'+project.id+'.zip';
        a.href=URL.createObjectURL(data);
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      }
    }catch(e:any){
      report(typeof e.response?.data?.detail==='string'?e.response.data.detail:'请求未完成，请检查项目状态。');
    }finally{
      wait(false);
    }
  }
  return <section className="space-y-3 rounded-2xl border border-[#ded8cd] bg-[#fffefb] p-5 text-sm">
    <button disabled={busy} onClick={()=>void submit('download')} className={button}>下载交付包 ZIP</button>
    <p>包含需求、迭代计划、变更决策、当前草案、评测摘要与人工记录。分享前请复核敏感信息。</p>
    {project.next_id?<Link className={button} to={'/delivery/'+project.next_id}>查看下一轮</Link>:
      <details>
        <summary className="cursor-pointer font-semibold">规划第 {(project.iteration||1)+1} 轮迭代</summary>
        <form className="mt-3 space-y-3" onSubmit={e=>{e.preventDefault();void submit('next')}}>
          <p>新一轮仅使用以下内容。上轮资料、草案与评测记录保留在本页。</p>
          <label className="block">迭代名称<input className={input} required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)}/></label>
          <label className="block">客户反馈与新目标<textarea className={input} required maxLength={2000} value={request} onChange={e=>setRequest(e.target.value)}/></label>
          <label className="block">本轮约束<textarea className={input} required maxLength={2000} value={constraints} onChange={e=>setConstraints(e.target.value)}/></label>
          <button className={button} disabled={busy||!title.trim()||!request.trim()||!constraints.trim()}>开始下一轮</button>
        </form>
      </details>}
    {error && <p role="alert">{error}</p>}
  </section>
}
