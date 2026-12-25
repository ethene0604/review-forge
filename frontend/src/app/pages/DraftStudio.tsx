import {useEffect, useRef, useState} from 'react';
import {editor} from 'monaco-editor/esm/vs/editor/editor.api.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';

globalThis.MonacoEnvironment={getWorker:()=>new EditorWorker()};

type Revision={code:string; tests:string; version?:number; origin?:string};
type Props={
  current:Revision;
  history:Revision[];
  readOnly:boolean;
  save:(value:Revision)=>void;
  close:()=>void;
  busy:boolean;
  error:string;
};

export default function DraftStudio({current,history,readOnly,save,close,busy,error}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const host=useRef<HTMLDivElement>(null);
  const [field,select]=useState<'code'|'tests'>('code');
  const [base,compare]=useState(-1);
  const [draft,edit]=useState({code:current.code,tests:current.tests});
  const latest=useRef(draft);
  const dirty=draft.code!==current.code||draft.tests!==current.tests;
  const valid=[draft.code,draft.tests].every(t=>t.trim()&&Array.from(t).length<=8000);
  const original=base<0?current:history[base];

  useEffect(()=>{
    const modal=dialog.current!;
    modal.showModal();
    return ()=>modal.close();
  },[]);
  useEffect(()=>{
    const diff=editor.createDiffEditor(host.current!,{
      automaticLayout:true,readOnly,renderSideBySide:true,
      useInlineViewWhenSpaceIsLimited:true,wordWrap:'on',minimap:{enabled:false},
      scrollBeyondLastLine:false,theme:'vs-dark',links:false,
    });
    const left=editor.createModel(original[field],'plaintext');
    const right=editor.createModel(latest.current[field],'plaintext');
    diff.setModel({original:left,modified:right});
    const listener=right.onDidChangeContent(()=>{
      latest.current={...latest.current,[field]:right.getValue()};
      edit(latest.current);
    });
    return ()=>{listener.dispose();diff.dispose();left.dispose();right.dispose()};
  },[field,original,readOnly]);

  function dismiss(){
    if(!busy && (!dirty||confirm('放弃未保存的草案改动？'))) close();
  }
  const button='cursor-pointer rounded-lg border border-black/15 px-3 py-2 text-sm disabled:opacity-50';
  return <dialog ref={dialog} aria-label="草案工作区" onCancel={e=>{e.preventDefault();dismiss()}}
    className="m-auto w-[94vw] max-w-6xl rounded-2xl bg-[#fffefb] p-5 backdrop:bg-black/50">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">草案工作区</h2>
      <button className={button} disabled={busy} onClick={dismiss}>关闭</button>
    </div>
    <div className="my-3 flex flex-wrap gap-2">
      {(['code','tests'] as const).map(k=><button key={k} className={button+' aria-pressed:bg-[#d9eee2]'} aria-pressed={field===k} onClick={()=>select(k)}>{k==='code'?'开发草案':'测试草案'}</button>)}
      <select className={button} aria-label="比较版本" value={base} onChange={e=>compare(Number(e.target.value))}>
        <option value={-1}>与当前保存版比较</option>
        {history.map((h,j)=><option value={j} key={j}>与 v{h.version} · {h.origin==='edit'?'人工':'模型'} 比较</option>)}
      </select>
    </div>
    <div ref={host} className="h-[52vh] min-h-48 overflow-hidden"/>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{readOnly?'已通过，只读':'修改后请重新验证'} · {Array.from(draft[field]).length} / 8000</span>
      {!readOnly && <button className={button+' bg-[#176453] text-white'} disabled={busy||!dirty||!valid} onClick={()=>save(draft)}>保存两份草案</button>}
    </div>
    {!valid && <p>请确保两份草案均非空且各不超过 8000 字符。</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </dialog>
}
