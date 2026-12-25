import { useState } from 'react';
import { GitPullRequest, UsersRound } from 'lucide-react';

type Scope = { implementation: string; acceptance: string };
type Task = Scope & { title: string };
type Suggestion = { index: number; reason: string; proposal: string };
type Impact = { summary: string; suggestions: Suggestion[] };

export type ChangeUpdate = Scope & { index: number };
export type PendingChange = {
  request: string;
  version: number;
  architecture: Impact;
  quality: Impact;
};
export type ChangeRecord = {
  request: string;
  version: number;
  at: string;
  decision: 'approved' | 'rejected';
  note: string;
  updates: { index: number; before: Scope; after: Scope }[];
};

type Project = {
  version: number;
  stage: string;
  plan?: { tasks: Task[] };
  work?: { status: string; scores?: unknown[] }[];
  pending_change?: PendingChange;
  changes?: ChangeRecord[];
};
type Run = (action: string, args?: { note?: string; updates?: ChangeUpdate[] }) => void;
type Props = { project: Project; run: Run; busy: boolean };

const panel = 'space-y-3 rounded-2xl border border-[#ded8cd] bg-[#fffefb] p-5 text-sm leading-6';
const input = 'mt-1 block w-full rounded-lg border border-[#d8d2c8] bg-white px-3 py-2 font-normal outline-none focus:border-[#207362] focus:ring-2 focus:ring-[#207362]/15';
const button = 'inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg px-3 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-50';
const primary = button + ' bg-[#176453] text-white hover:bg-[#114b40]';
const secondary = button + ' border border-[#d8d2c8] bg-white hover:border-[#176453]';
const hint = 'whitespace-pre-wrap text-[#716b62]';
const fields = { implementation: '实现路径', acceptance: '验收条件' };
const keys = Object.keys(fields) as (keyof Scope)[];

function NewChange({ run, busy }: Pick<Props, 'run' | 'busy'>) {
  const [request, setRequest] = useState('');
  const note = request.trim();
  return <details className={panel}>
    <summary className="cursor-pointer font-semibold">
      <GitPullRequest className="mr-2 inline text-[#176453]" size={16} />登记需求变更
    </summary>
    <label className="block">客户变更要求
      <textarea className={input} rows={3} maxLength={2000} value={request}
        placeholder="客户希望调整哪些行为？请填写脱敏后的要求和原因。"
        onChange={e => setRequest(e.target.value)} />
    </label>
    <p className={hint}>可请架构师与测试工程师分析影响，或直接手动提案。提交后暂停开发与验收，等待人工决策。</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} disabled={busy || !note} onClick={() => run('analyze_change', { note })}>
        <UsersRound size={16} />分析变更影响
      </button>
      <button type="button" className={secondary} disabled={busy || !note} onClick={() => run('propose_change', { note })}>
        手动提案
      </button>
    </div>
  </details>;
}

function Review({ pending, tasks, work, run, busy }: Pick<Props, 'run' | 'busy'> & {
  pending: PendingChange; tasks: Task[]; work: Project['work'];
}) {
  const [note, setNote] = useState('');
  const [drafts, setDrafts] = useState(() => tasks.map(({ implementation, acceptance }) =>
    ({ selected: false, implementation, acceptance })));
  function edit(index: number, patch: Partial<typeof drafts[number]>) {
    setDrafts(current => current.map((d, i) => i === index ? { ...d, ...patch } : d));
  }
  const updates = drafts.flatMap((d, index) => d.selected ? [{
    index, implementation: d.implementation.trim(), acceptance: d.acceptance.trim(),
  }] : []);
  const invalid = updates.filter(u => !u.implementation || !u.acceptance ||
    keys.every(k => tasks[u.index][k] === u[k])).map(u => u.index);
  const canDecide = !busy && !!note.trim();
  const { architecture, quality } = pending;
  return <fieldset disabled={busy} className={panel + ' min-w-0 border-[#95bbae]'}>
    <h2 className="text-lg font-semibold">需求变更待评审</h2>
    <div className="space-y-2 rounded-xl bg-[#edf6f1] p-4 whitespace-pre-wrap">
      <p><strong>客户要求　</strong>{pending.request}</p>
      {architecture.summary && <p><strong>架构师　</strong>{architecture.summary}</p>}
      {quality.summary && <p><strong>测试工程师　</strong>{quality.summary}</p>}
    </div>
    <p className={hint}>勾选受影响任务，为每项修改至少一个字段。批准后这些任务须重新验收，其他任务保留原进度。</p>
    {tasks.map((task, i) => {
      const draft = drafts[i];
      const suggestions = {
        implementation: architecture.suggestions.find(s => s.index === i),
        acceptance: quality.suggestions.find(s => s.index === i),
      };
      return <section key={i} className="space-y-3 border-t border-black/10 pt-3">
        <label className="flex cursor-pointer items-start gap-2 font-semibold">
          <input type="checkbox" className="mt-1 size-4 shrink-0 accent-[#176453]" checked={draft.selected}
            onChange={e => edit(i, { selected: e.target.checked })} />
          任务 {i + 1} · {task.title}
        </label>
        {keys.map(k => {
          const suggestion = suggestions[k];
          if (!draft.selected && !suggestion) return null;
          return <div key={k} className="space-y-2">
            <p className={hint}>原{fields[k]} · {task[k]}</p>
            {suggestion && <div className="space-y-1 rounded-lg bg-[#f6f3ec] p-3 whitespace-pre-wrap">
              <p><strong>{k === 'implementation' ? '架构师' : '测试工程师'}　</strong>{suggestion.reason}</p>
              <p>{suggestion.proposal}</p>
              <button type="button" className="cursor-pointer font-semibold text-[#176453] underline underline-offset-4 disabled:no-underline disabled:opacity-50"
                disabled={draft.selected && draft[k] === suggestion.proposal}
                onClick={() => edit(i, { selected: true, [k]: suggestion.proposal })}>
                {k === 'implementation' ? '采纳实现建议' : '采纳验收建议'}
              </button>
            </div>}
            {draft.selected && <label className="block">新{fields[k]}
              <textarea className={input} aria-label={`任务 ${i + 1} 新${fields[k]}`} rows={3} maxLength={2000}
                value={draft[k]} onChange={e => edit(i, { [k]: e.target.value })} />
            </label>}
          </div>;
        })}
        {invalid.includes(i) && <p className="text-amber-800">请填完整两个字段，并修改其中至少一项。</p>}
        {draft.selected && !!work?.[i]?.scores?.length && <p className="text-amber-800">
          批准后须沿用原样例 ID 和预期值重新评测。如需更换基准，请安排到下一轮迭代。
        </p>}
      </section>;
    })}
    <label className="block border-t border-black/10 pt-3">决策意见
      <textarea className={input} rows={2} maxLength={2000} value={note}
        placeholder="记录批准或驳回的依据" onChange={e => setNote(e.target.value)} />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={primary} disabled={!canDecide || !updates.length || !!invalid.length}
        onClick={() => run('approve_change', { note: note.trim(), updates })}>批准变更</button>
      <button type="button" className={secondary} disabled={!canDecide}
        onClick={() => run('reject_change', { note: note.trim() })}>驳回变更</button>
      <span className={hint}>已选 {updates.length} / {tasks.length} 项</span>
    </div>
  </fieldset>;
}

function History({ changes, tasks }: { changes: ChangeRecord[]; tasks: Task[] }) {
  return <details className={panel}>
    <summary className="cursor-pointer font-semibold">变更记录 · {changes.length}</summary>
    {changes.slice().reverse().map(change => <article key={change.version} className="space-y-2 border-t border-black/10 pt-3">
      <div className="flex flex-wrap justify-between gap-1">
        <strong>v{change.version} · {change.decision === 'approved' ? '已批准' : '已驳回'}</strong>
        <time className={hint} dateTime={change.at}>{new Date(change.at).toLocaleString()}</time>
      </div>
      <p className="whitespace-pre-wrap">{change.request}</p>
      <p className={hint}>决策意见 · {change.note}</p>
      {change.updates.map(({ index, before, after }) => <section key={index} className="rounded-lg bg-[#f6f3ec] p-3">
        <strong>任务 {index + 1} · {tasks[index].title}</strong>
        {keys.map(k => before[k] !== after[k] && <div key={k} className="mt-2 whitespace-pre-wrap">
          <p className={hint}>原{fields[k]} · {before[k]}</p>
          <p className="text-[#176453]">新{fields[k]} · {after[k]}</p>
        </div>)}
      </section>)}
    </article>)}
  </details>;
}

export function DeliveryChanges({ project, run, busy }: Props) {
  const { stage, pending_change: pending, changes = [], plan, work } = project;
  if (!plan) return null;
  const editable = stage === 'build' || stage === 'verify';
  if (editable && pending) {
    return <Review key={pending.version} pending={pending} tasks={plan.tasks} work={work} run={run} busy={busy} />;
  }
  return <>
    {editable && <NewChange run={run} busy={busy} />}
    {!!changes.length && <History changes={changes} tasks={plan.tasks} />}
  </>;
}
