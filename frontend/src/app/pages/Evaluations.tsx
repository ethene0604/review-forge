import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router';
import { ArrowRight, Download, Loader2, ShieldCheck } from 'lucide-react';
import client from '../api/client';

type Artifact = { summary: string; findings: { severity: string; issue: string; recommendation: string }[] };
type Evaluation = {
  id: string; version: number; stage: string; round: number;
  brief: { title: string; objective: string; constraints: string; proposal: string };
  artifacts: Record<string, Artifact>; error: string | null;
  decisions: { action: string; note: string; round: number }[];
  history: { stage: string; round: number; at: string; error?: string }[];
};
const stages: Record<string, string> = { analysis: '需求分析', design: '方案设计', review: '质量与安全评审', report: '报告汇总', awaiting_decision: '等待人工确认', approved: '已通过', rejected: '已拒绝' };
const roles: Record<string, string> = { analysis: '产品分析师', design: '架构师', quality: '质量评审员', security: '安全评审员', report: '评估报告' };
const button = 'inline-flex items-center justify-center gap-2 rounded-lg bg-[#207362] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#185c4e] active:translate-y-px disabled:opacity-50';
const input = 'w-full rounded-lg border border-[#d8d0c3] bg-white p-3 text-sm outline-none focus:ring-2 focus:ring-[#207362]';

function errorText(error: unknown) {
  const detail = (error as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
  return typeof detail === 'string' ? detail : '请求失败，请检查网络后重试。';
}

export function Evaluations() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [items, setItems] = useState<{ id: string; title: string; stage: string; round: number }[]>([]);
  const [item, setItem] = useState<Evaluation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [brief, setBrief] = useState({ title: '', objective: '', constraints: '', proposal: '' });

  useEffect(() => {
    let alive = true;
    setError(''); setItem(null);
    client.get(id ? `/evaluations/${id}` : '/evaluations')
      .then(r => { if (alive) { if (id) setItem(r.data.data); else setItems(r.data.data); } })
      .catch(e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [id]);

  async function create(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { const r = await client.post('/evaluations', brief); navigate(`/evaluations/${r.data.data.id}`); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  async function run() {
    if (!item) return;
    setBusy(true); setError('');
    try {
      let current = item;
      while (['analysis', 'design', 'review', 'report'].includes(current.stage)) {
        const r = await client.post(`/evaluations/${id}/advance`, { version: current.version }, { timeout: 110000 });
        current = r.data.data; setItem(current);
        if (current.error) break;
      }
    } catch (e) {
      setError(errorText(e));
      const latest = await client.get(`/evaluations/${id}`).catch(() => null);
      if (latest) setItem(latest.data.data);
    } finally { setBusy(false); }
  }

  async function decide(action: string) {
    if (!item) return;
    setBusy(true); setError('');
    try {
      const r = await client.post(`/evaluations/${id}/decision`, { version: item.version, action, note });
      setItem(r.data.data); setNote('');
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  async function download() {
    try {
      const r = await client.get(`/evaluations/${id}/export`, { responseType: 'blob' });
      const url = URL.createObjectURL(r.data); const anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'enterprise-evaluation.md'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError(errorText(e)); }
  }

  return <div className="mx-auto w-full max-w-6xl space-y-8 p-4 md:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#d8d0c3] pb-6">
      <div><p className="mb-2 text-sm font-semibold text-[#207362]">MADF / 决策工作台</p><h1 className="text-3xl font-semibold tracking-tight">{item ? item.brief.title : '企业方案评估'}</h1><p className="mt-3 text-sm text-[#766b5a]">从业务约束到技术取舍，让每项风险与决策都有记录。</p></div>
      {id && <Link className="text-sm text-[#207362] underline" to="/evaluations">返回评估列表</Link>}
    </header>
    {(error || item?.error) && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{error || item?.error}</div>}
    {!id ? <div className="grid gap-8 lg:grid-cols-[1.2fr_1fr]">
      <form onSubmit={create} className="space-y-5 rounded-xl border border-[#d8d0c3] bg-[#fffdf8] p-6">
        <h2 className="text-xl font-semibold">提交待评估方案</h2>
        {(['title', 'objective', 'constraints', 'proposal'] as const).map(key => <label key={key} className="block space-y-2 text-sm font-medium"><span>{{ title: '评估名称', objective: '业务目标（至少 10 字）', constraints: '预算、交付期限与技术约束', proposal: '现有方案或参考资料（可选）' }[key]}</span>
          {key === 'title' ? <input className={input} required maxLength={200} value={brief[key]} onChange={e => setBrief({ ...brief, [key]: e.target.value })} /> : <textarea className={input} rows={key === 'objective' ? 4 : 3} required={key !== 'proposal'} minLength={key === 'objective' ? 10 : undefined} maxLength={key === 'proposal' ? 20000 : 10000} value={brief[key]} onChange={e => setBrief({ ...brief, [key]: e.target.value })} />}
        </label>)}
        <button className={button} disabled={busy}>{busy ? <Loader2 className="animate-spin" size={16} /> : <ArrowRight size={16} />}创建评估</button>
      </form>
      <section className="space-y-4"><h2 className="text-xl font-semibold">最近评估</h2>{!items.length && <p className="text-sm text-[#766b5a]">还没有评估。提交业务目标，开始第一份方案评审。</p>}
        {items.map(row => <Link key={row.id} to={`/evaluations/${row.id}`} className="block rounded-xl border border-[#d8d0c3] bg-[#fffdf8] p-5 transition hover:-translate-y-0.5 hover:border-[#207362]"><h3 className="font-semibold">{row.title}</h3><p className="mt-2 text-sm text-[#766b5a]">{stages[row.stage]} · 版本 {row.round}</p></Link>)}
      </section>
    </div> : !item ? <p role="status">正在加载评估…</p> : <>
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[#1d1a16] p-6 text-[#f0d9ad]">
        <div><p className="text-sm">方案版本 {item.round} / 3</p><h2 className="mt-2 text-xl font-semibold" aria-live="polite">{stages[item.stage]}</h2></div>
        <div className="flex flex-wrap gap-3">{['analysis', 'design', 'review', 'report'].includes(item.stage) && <button className={button} onClick={run} disabled={busy}>{busy && <Loader2 size={16} className="animate-spin" />}{busy ? '正在评估，请稍候' : item.error ? '重试当前阶段' : '继续评估'}</button>}<button onClick={download} className="inline-flex items-center gap-2 rounded-lg border border-[#766b5a] px-4 py-2 text-sm"><Download size={16} />导出 Markdown</button></div>
      </section>
      <details className="rounded-xl border border-[#d8d0c3] p-5"><summary className="cursor-pointer font-semibold">业务目标与约束</summary><p className="mt-4 whitespace-pre-wrap">{item.brief.objective}</p><p className="mt-4 whitespace-pre-wrap text-[#766b5a]">{item.brief.constraints}</p><p className="mt-4 whitespace-pre-wrap">{item.brief.proposal}</p></details>
      {Object.entries(item.artifacts).map(([role, artifact]) => <section key={role} className="rounded-xl border border-[#d8d0c3] bg-[#fffdf8] p-6"><h2 className="mb-4 flex items-center gap-2 text-xl font-semibold"><ShieldCheck size={20} className="text-[#207362]" />{roles[role]}</h2><p className="whitespace-pre-wrap text-sm leading-7">{artifact.summary}</p>{artifact.findings.map((finding, i) => <div key={i} className="mt-4 border-l-2 border-[#ba7445] pl-4 text-sm"><span className="font-semibold">{{ high: '高风险', medium: '中风险', low: '低风险' }[finding.severity]} · {finding.issue}</span><p className="mt-2 text-[#766b5a]">建议：{finding.recommendation}</p></div>)}</section>)}
      {item.stage === 'awaiting_decision' && <section className="space-y-4 rounded-xl border border-[#207362] p-6"><h2 className="text-xl font-semibold">确认评估结论</h2><p className="text-sm text-[#766b5a]">请审阅风险后决策。要求修改会生成下一版方案，最多三个版本。</p><label className="block text-sm">决策意见<textarea className={`${input} mt-2`} rows={3} maxLength={4000} value={note} onChange={e => setNote(e.target.value)} /></label><div className="flex flex-wrap gap-3"><button className={button} disabled={busy} onClick={() => decide('approve')}>通过方案</button><button className={button} disabled={busy || !note.trim() || item.round >= 3} onClick={() => decide('revise')}>要求修改</button><button className={button} disabled={busy} onClick={() => decide('reject')}>拒绝方案</button></div></section>}
      {!!item.decisions.length && <section><h2 className="mb-4 text-xl font-semibold">人工决策记录</h2>{item.decisions.map((d, i) => <p key={i} className="mb-3 text-sm">版本 {d.round} · {{ approve: '通过', reject: '拒绝', revise: '要求修改' }[d.action]}：{d.note || '无附加意见'}</p>)}</section>}
      <details className="border-t border-[#d8d0c3] pt-4 text-sm"><summary className="cursor-pointer">阶段记录（{item.history.length}）</summary>{item.history.map((h, i) => <p className="mt-3" key={i}>版本 {h.round} · {stages[h.stage]} · {new Date(h.at).toLocaleString()} {h.error ? '执行失败' : '已保存'}</p>)}</details>
    </>}
  </div>;
}
