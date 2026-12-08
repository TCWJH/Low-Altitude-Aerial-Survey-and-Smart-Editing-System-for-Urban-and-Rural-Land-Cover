import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, ArrowUpRight, CalendarClock, ClipboardCheck, MapPin, PackageCheck, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../api/client';
import { TASK_STATUS_META } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import type { Task } from '../types/api';
import './surveyWorkspace.css';

const queues = [
  { key: 'ACTIVE', label: '进行中', icon: Activity },
  { key: 'OVERDUE', label: '有逾期事项', icon: CalendarClock },
  { key: 'REVIEW', label: '审核待办', icon: ClipboardCheck },
  { key: 'FIELD', label: '有待核查事项', icon: MapPin },
  { key: 'ARCHIVED', label: '已通过审核', icon: PackageCheck },
] as const;
type Queue = (typeof queues)[number]['key'];

interface WorkRow {
  task_id: string;
  task_name: string;
  status: Task['status'];
  version: number;
  assignee: string | null;
  deadline: string | null;
  overdue: boolean;
  awaiting_review: boolean;
  blocking_issues: number;
  pending_checks: number;
  priority_checks: number;
  overdue_checks: number;
  last_review: string | null;
}

interface Overview {
  as_of: string;
  counts: Record<Queue, number>;
  tasks: WorkRow[];
}

function belongs(task: WorkRow, queue: Queue) {
  switch (queue) {
    case 'ACTIVE': return task.status !== 'done' || task.pending_checks > 0;
    case 'OVERDUE': return task.overdue || task.overdue_checks > 0;
    case 'REVIEW': return task.awaiting_review || task.blocking_issues > 0 || task.last_review === 'reject' && task.status !== 'done';
    case 'FIELD': return task.pending_checks > 0;
    case 'ARCHIVED': return task.status === 'done';
  }
}

export function OperationsOverviewPage() {
  const user = useAuthStore((state) => state.user);
  const [queue, setQueue] = useState<Queue>('ACTIVE');
  const [search, setSearch] = useState('');
  const result = useQuery({
    queryKey: ['operations-overview', user?.id],
    queryFn: async () => (await apiClient.get<Overview>('/operations/overview')).data,
    enabled: Boolean(user),
  });
  const keyword = search.trim().toLowerCase();
  const rows = result.data?.tasks.filter((task) => belongs(task, queue)
    && [task.task_name, task.assignee ?? ''].some((value) => value.toLowerCase().includes(keyword))) ?? [];
  return <main className="survey-workspace mx-auto w-full max-w-[1360px] space-y-4 p-4 md:p-6">
    <header className="survey-header">
      <div className="survey-heading">
        <div className="flex items-center gap-3">
          <span className="survey-tool-icon"><Activity size={22} /></span><h1>作业总览</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <Link to="/field-checks?view=mine" className="inline-flex items-center gap-2 rounded border border-slate-300 px-3 py-1.5 text-sm">
          <MapPin size={14} />分给我的巡查
        </Link>
        <button type="button" onClick={() => void result.refetch()} disabled={result.isFetching}
          className="inline-flex items-center gap-2 rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50">
          <RefreshCw size={14} />刷新作业状态
        </button>
        </div>
      </div>
      <p className="text-sm text-slate-600">查看可以处理的任务，优先跟进逾期调查、审核阻断和高优先级巡查。</p>
    </header>
    {result.isPending && <p role="status">正在读取作业…</p>}
    {result.error && <p role="alert" className="text-sm text-red-700">{result.error.message}</p>}
    {result.data && <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5" aria-label="工作队列">
        {queues.map(({ key, label, icon: Icon }) => <button type="button" key={key}
          className={'survey-panel flex flex-col gap-2 rounded border bg-white p-3 text-left md:p-4 ' +
            (key === queue ? 'ring-2 ring-[#1B4965] ring-offset-1' : 'border-slate-200 hover:ring-1 hover:ring-slate-400')}
          aria-pressed={key === queue} onClick={() => setQueue(key)}>
          <span className="flex items-center gap-2 text-sm"><Icon size={16} />{label}</span>
          <span className="text-2xl font-semibold tabular-nums">{result.data?.counts[key] ?? 0}</span>
        </button>)}
      </div>
      <section className="survey-panel space-y-3 rounded border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-semibold">{queues.find((item) => item.key === queue)?.label}</h2>
            <p className="mt-1 text-xs text-slate-600">截至 {result.data.as_of} · {rows.length} 个任务</p>
          </div>
          <label className="grid w-full max-w-xs gap-1 text-xs">搜索任务或责任人
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              className="h-9 rounded border border-slate-300 bg-transparent px-2.5 text-sm" />
          </label>
        </div>
        {!rows.length && <p className="rounded bg-slate-50 p-3 text-sm text-slate-600">当前筛选下没有待办任务。</p>}
        <ul className="divide-y divide-slate-200">
          {rows.map((task) => <li key={task.task_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <h3 className="break-words text-sm font-semibold">{task.task_name}</h3>
              <p className="mt-1 text-xs text-slate-600">
                {TASK_STATUS_META[task.status].label} · v{task.version} · {task.assignee ?? '创建者负责'}
                {task.deadline ? ` · 截止 ${task.deadline}` : ''}
              </p>
              <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
                {task.overdue && <span className="font-medium text-rose-700">已逾期</span>}
                {task.blocking_issues > 0 && <span className="font-medium text-rose-700">整改阻断 {task.blocking_issues}</span>}
                {task.awaiting_review && <span>等待审核</span>}
                {task.last_review === 'reject' && task.status !== 'done' && <span>待重新提交</span>}
                {task.overdue_checks > 0 && <span className="font-medium text-rose-700">巡查逾期 {task.overdue_checks}</span>}
                {task.pending_checks > 0 && <span>待核查 {task.pending_checks}{task.priority_checks > 0 ? ` · 优先 ${task.priority_checks}` : ''}</span>}
              </p>
            </div>
            <div className="flex flex-wrap gap-3 text-sm">
              <Link className="inline-flex items-center gap-1 underline" to={
                user?.role === 'reviewer' && task.status === 'reviewing'
                  ? `/reviews/${task.task_id}` : `/tasks/${task.task_id}`
              }>任务 <ArrowUpRight size={13} /></Link>
              {task.pending_checks > 0 && <Link className="underline" to={`/field-checks?task=${task.task_id}`}>巡查</Link>}
              {task.version > 0 && ['reviewing', 'done'].includes(task.status) &&
                <Link className="underline" to={`/tasks/${task.task_id}/delivery`}>交付检查</Link>}
            </div>
          </li>)}
        </ul>
      </section>
    </>}
  </main>;
}
