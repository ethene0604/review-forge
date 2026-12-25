import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, CheckCircle2, ChevronUp, FileCheck2, GitPullRequest, Layers, Plus, RotateCcw, Search, ShieldCheck } from 'lucide-react';

export const stages = {
  new: '客户需求', clarify: '需求澄清', review: '迭代计划',
  build: '开发验证', verify: '交付验收', done: '已交付',
};

export type Summary = {
  id: string;
  title: string;
  stage: keyof typeof stages;
  updated_at: string;
  iteration?: number;
  progress?: { total: number; passed: number; failed: number; replay_due: number };
  pending_change?: boolean;
};

type Brief = { title: string; request: string; constraints: string };
type Props = { projects: Summary[]; busy: boolean; error: string; create: (brief: Brief) => void };

const example = {
  title: '销售订单查询助手',
  request: '销售希望按订单号查询发货进度，减少向仓库反复询问的时间。',
  constraints: '仅使用脱敏样例数据，只读查询，销售只能查看本人订单。',
};

const input = 'min-w-0 rounded-lg border border-[#d8d2c8] bg-white px-3 py-2.5 text-sm font-normal outline-none focus:border-[#207362] focus:ring-2 focus:ring-[#207362]/15';
const primary = 'inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#176453] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#114b40] disabled:opacity-50';

function NewProject({ create, busy }: Pick<Props, 'create' | 'busy'>) {
  const [brief, setBrief] = useState<Brief>({ title: '', request: '', constraints: '' });
  const ready = Object.values(brief).every(value => value.trim());
  return (
    <form className="space-y-4 rounded-2xl border border-[#ded8cd] bg-[#fffefb] p-4 sm:p-6"
      onSubmit={event => {
        event.preventDefault();
        if (ready && !busy) create(brief);
      }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">新建项目</h2>
        <button type="button" className="cursor-pointer text-sm font-semibold text-[#176453] hover:underline"
          onClick={() => setBrief(example)}>填入订单示例</button>
      </div>
      <label className="grid gap-1.5 text-sm">项目名称
        <input className={input} required maxLength={200} value={brief.title}
          onChange={event => setBrief({ ...brief, title: event.target.value })}/>
      </label>
      <div className="grid gap-4 lg:grid-cols-2">
        <label className="grid gap-1.5 text-sm">客户原话
          <textarea className={input} required rows={4} maxLength={2000} value={brief.request}
            placeholder="谁在什么场景遇到了什么问题？"
            onChange={event => setBrief({ ...brief, request: event.target.value })}/>
        </label>
        <label className="grid gap-1.5 text-sm">环境与约束
          <textarea className={input} required rows={4} maxLength={2000} value={brief.constraints}
            placeholder="已有系统、权限范围、时间要求"
            onChange={event => setBrief({ ...brief, constraints: event.target.value })}/>
        </label>
      </div>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <p className="flex gap-2 text-sm leading-6 text-[#716b62]">
          <ShieldCheck aria-hidden size={17} className="mt-1 shrink-0"/>
          生成时会将项目资料和相关验证记录发送给已配置的模型。请先脱敏，勿填写密钥。
        </p>
        <button className={primary + ' shrink-0'} disabled={!ready || busy}><Plus aria-hidden size={17}/>创建项目</button>
      </div>
    </form>
  );
}

const filters = [
  { id: 'all', label: '全部项目', icon: Layers },
  { id: 'change', label: '待变更评审', icon: GitPullRequest },
  { id: 'repair', label: '待修复/重测', icon: RotateCcw },
  { id: 'verify', label: '待验收', icon: FileCheck2 },
  { id: 'done', label: '已交付', icon: CheckCircle2 },
] as const;
type Filter = typeof filters[number]['id'];

function priority(row: Summary) {
  if (row.stage === 'done') return 'done';
  if (row.pending_change) return 'change';
  if (row.progress?.failed || row.progress?.replay_due) return 'repair';
  if (row.stage === 'verify') return 'verify';
  return 'active';
}

const nextSteps = {
  new: '准备访谈', clarify: '补充客户答复', review: '确认迭代范围',
  build: '继续开发验证', verify: '记录验收意见', done: '查看交付包',
};

function ProjectRow({ row }: { row: Summary }) {
  const { progress, stage } = row;
  const next = priority(row);
  const attention = next === 'change' || next === 'repair';
  const action = next === 'change' ? '评审需求变更' : next === 'repair'
    ? (progress?.failed ? '修复失败任务' : '重新评测') : nextSteps[stage];
  const updated = new Date(row.updated_at);
  return (
    <li>
      <Link to={'/delivery/' + row.id}
        className="group grid min-w-0 items-center gap-3 px-4 py-5 hover:bg-[#f1f7f2] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#176453] sm:px-5 lg:grid-cols-[minmax(0,1fr)_180px_144px] lg:gap-6">
        <div className="min-w-0">
          <h3 className="break-words text-base font-semibold group-hover:text-[#176453]">{row.title}</h3>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#716b62]">
            <span className="rounded bg-[#efebe2] px-2 py-1 text-[#564e42]">{stages[stage]}</span>
            <span>第 {row.iteration ?? 1} 轮</span>
            {Number.isFinite(updated.getTime()) && <time dateTime={row.updated_at}>
              更新于 {updated.toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
            </time>}
          </div>
        </div>
        <div className="text-xs text-[#716b62]">
          {progress && progress.total > 0 ? <>
            <div className="flex flex-wrap justify-between gap-1">
              <span>{progress.passed} / {progress.total} 已通过</span>
              {progress.failed > 0 && <span className="text-red-700">{progress.failed} 待修复</span>}
              {progress.replay_due > 0 && <span className="text-amber-800">{progress.replay_due} 待重测</span>}
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#e9e5dd]" role="progressbar"
              aria-label="任务通过数" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.passed}>
              <div className="h-full rounded-full bg-[#207362]" style={{ width: (100 * progress.passed / progress.total) + '%' }}/>
            </div>
          </> : ['new', 'clarify', 'review'].includes(stage) && '尚未确认任务'}
        </div>
        <span className={'flex items-center gap-2 text-sm font-semibold lg:justify-end ' + (attention ? 'text-amber-800' : 'text-[#176453]')}>
          {action}<ArrowRight aria-hidden size={16}/>
        </span>
      </Link>
    </li>
  );
}

export function DeliveryDesk({ projects, busy, error, create }: Props) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const term = query.trim().toLowerCase();
  const matches = projects.filter(row => (!stage || row.stage === stage) && row.title.toLowerCase().includes(term));
  const visible = matches.filter(row => filter === 'all' || priority(row) === filter);
  const empty = projects.length === 0;

  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold tracking-tight">交付工作台</h1>
      {!empty && <button className={primary} type="button" aria-expanded={creating} aria-controls="delivery-create"
        onClick={() => setCreating(!creating)}>
        {creating ? <><ChevronUp aria-hidden size={17}/>收起表单</> : <><Plus aria-hidden size={17}/>新建项目</>}
      </button>}
    </div>
    {empty && !busy && !error && <p className="text-sm leading-6 text-[#716b62]">
      从第一次客户访谈开始。创建项目后可导入脱敏资料，让业务分析师生成澄清问题，再与客户确认迭代计划。
    </p>}
    <div id="delivery-create" hidden={!empty && !creating}>
      <NewProject create={create} busy={busy}/>
    </div>
    {!empty && <section className="overflow-hidden rounded-2xl border border-[#ded8cd] bg-[#fffefb]">
      <div className="flex flex-wrap items-center gap-3 p-4 sm:p-5">
        <h2 className="mr-auto text-lg font-semibold">最近更新</h2>
        <div className="relative w-full sm:w-56">
          <Search aria-hidden size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#716b62]"/>
          <input type="search" aria-label="搜索项目名称" placeholder="搜索项目名称" className={input + ' w-full pl-9'}
            value={query} onChange={event => setQuery(event.target.value)}/>
        </div>
        <select aria-label="交付阶段" className={input + ' w-full sm:w-auto'} value={stage}
          onChange={event => setStage(event.target.value)}>
          <option value="">全部阶段</option>
          {Object.entries(stages).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <div role="group" aria-label="项目筛选" className="flex flex-wrap gap-2 px-4 pb-4 sm:px-5">
        {filters.map(({ id, label, icon: Icon }) => {
          const count = id === 'all' ? matches.length : matches.filter(row => priority(row) === id).length;
          return <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}
            className={'flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm ' +
              (filter === id ? 'bg-[#176453] text-white' : 'bg-[#f6f3ec] text-[#564e42] hover:bg-[#eae5da]')}>
            <Icon aria-hidden size={15} className="hidden sm:block"/>{label}<strong className="tabular-nums">{count}</strong>
          </button>;
        })}
      </div>
      {visible.length ? <ul className="divide-y divide-[#e9e5dd] border-t border-[#ded8cd]">
        {visible.map(row => <ProjectRow key={row.id} row={row}/>)}
      </ul> : <div className="space-y-3 border-t border-[#ded8cd] p-8 text-center text-sm text-[#716b62]">
        <p role="status">没有符合条件的项目</p>
        <button type="button" className="cursor-pointer font-semibold text-[#176453] hover:underline"
          onClick={() => { setFilter('all'); setStage(''); setQuery(''); }}>清除筛选</button>
      </div>}
    </section>}
  </>;
}
