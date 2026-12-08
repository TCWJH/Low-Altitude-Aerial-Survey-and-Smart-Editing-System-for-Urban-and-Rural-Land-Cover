import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  CalendarClock,
  ClipboardCheck,
  Inbox,
  MapPin,
  PackageCheck,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../api/client';
import { TASK_STATUS_META } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import type { Task } from '../types/api';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { PageHeader } from '../components/ui/PageHeader';
import { TableSkeleton } from '../components/ui/Skeleton';
import { SearchInput, Toolbar } from '../components/ui/Toolbar';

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
  const activeQueueLabel = queues.find((item) => item.key === queue)?.label;
  return <main className="mx-auto w-full max-w-[1680px] px-5 py-5 lg:px-8">
    <PageHeader
      icon={<Activity className="h-4 w-4" aria-hidden />}
      title="作业总览"
      count={result.data ? `${result.data.tasks.length} 个任务` : undefined}
      description="查看可以处理的任务，优先跟进逾期调查、审核阻断和高优先级巡查。"
      actions={<>
        <Link
          to="/field-checks?view=mine"
          className="inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--gis-radius-md)] border border-line bg-surface px-3 text-xs font-medium text-ink transition-colors hover:bg-subtle"
        >
          <MapPin className="h-3.5 w-3.5" aria-hidden />
          分给我的巡查
        </Link>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
          loading={result.isFetching}
          onClick={() => void result.refetch()}
        >
          刷新作业状态
        </Button>
      </>}
    />
    {result.isPending && <div className="mt-4 overflow-hidden rounded-xl border border-line bg-surface p-4">
      <TableSkeleton rows={5} columns={4} />
    </div>}
    {result.error && <div role="alert" className="mt-4">
      <EmptyState
        icon={<AlertCircle className="h-6 w-6" />}
        title="作业数据加载失败"
        description={result.error.message}
        action={<Button variant="secondary" size="sm" onClick={() => void result.refetch()}>重新加载</Button>}
      />
    </div>}
    {result.data && <>
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-5" aria-label="工作队列">
        {queues.map(({ key, label, icon: Icon }) => <button type="button" key={key}
          className={'flex flex-col gap-2 rounded-xl border bg-surface p-4 text-left transition-colors ' +
            (key === queue
              ? 'border-accent ring-1 ring-accent'
              : 'border-line hover:border-line-strong')}
          aria-pressed={key === queue} onClick={() => setQueue(key)}>
          <span className="flex items-center gap-1.5 text-[11px] uppercase leading-4 tracking-wide text-ink-3">
            <Icon size={13} aria-hidden />{label}
          </span>
          <span className="font-mono-tabular text-2xl font-semibold leading-8 text-ink">{result.data?.counts[key] ?? 0}</span>
        </button>)}
      </div>
      <section className="mt-4 overflow-hidden rounded-xl border border-line bg-surface" aria-label="任务队列">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line px-3.5 py-2.5">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-[13px] font-semibold leading-5 text-ink">{activeQueueLabel}</h2>
            <p className="font-mono-tabular text-xs leading-5 text-ink-3">
              截至 {result.data.as_of} · {rows.length} 个任务
            </p>
          </div>
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="搜索任务或责任人"
            aria-label="搜索任务或责任人"
            className="w-full sm:w-64"
          />
        </div>
        {rows.length === 0 ? (
          <EmptyState
            compact
            icon={<Inbox className="h-5 w-5" />}
            title="当前队列没有任务"
            description="换个队列，或清空搜索关键词后再看。"
          />
        ) : (
          <ul>
            {rows.map((task) => <li key={task.task_id}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-3.5 py-2.5 transition-colors first:border-t-0 hover:bg-subtle/60">
              <div className="min-w-0">
                <h3 className="break-words text-[13px] font-semibold leading-5 text-ink">{task.task_name}</h3>
                <p className="mt-0.5 text-xs leading-5 text-ink-3">
                  {TASK_STATUS_META[task.status].label} · v{task.version} · {task.assignee ?? '创建者负责'}
                  {task.deadline ? ` · 截止 ${task.deadline}` : ''}
                </p>
                <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] leading-4">
                  {task.overdue && <span className="font-medium text-danger">已逾期</span>}
                  {task.blocking_issues > 0 && <span className="font-medium text-danger">整改阻断 {task.blocking_issues}</span>}
                  {task.awaiting_review && <span className="text-ink-3">等待审核</span>}
                  {task.last_review === 'reject' && task.status !== 'done' && <span className="text-ink-3">待重新提交</span>}
                  {task.overdue_checks > 0 && <span className="font-medium text-danger">巡查逾期 {task.overdue_checks}</span>}
                  {task.pending_checks > 0 && <span className="text-ink-3">待核查 {task.pending_checks}{task.priority_checks > 0 ? ` · 优先 ${task.priority_checks}` : ''}</span>}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline" to={
                  user?.role === 'reviewer' && task.status === 'reviewing'
                    ? `/reviews/${task.task_id}` : `/tasks/${task.task_id}`
                }>任务 <ArrowUpRight size={13} aria-hidden /></Link>
                {task.pending_checks > 0 &&
                  <Link className="text-xs text-ink-2 underline-offset-2 hover:text-accent-ink hover:underline"
                    to={`/field-checks?task=${task.task_id}`}>巡查</Link>}
                {task.version > 0 && ['reviewing', 'done'].includes(task.status) &&
                  <Link className="text-xs text-ink-2 underline-offset-2 hover:text-accent-ink hover:underline"
                    to={`/tasks/${task.task_id}/delivery`}>交付检查</Link>}
              </div>
            </li>)}
          </ul>
        )}
      </section>
    </>}
  </main>;
}
