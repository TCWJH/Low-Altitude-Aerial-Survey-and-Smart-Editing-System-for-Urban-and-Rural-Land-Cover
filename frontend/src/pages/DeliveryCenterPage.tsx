import { useState, type ReactNode } from 'react';
import { AlertCircle, Archive, ArrowUpRight, CheckCircle2, FileArchive, Inbox, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { canViewTaskPolygons } from '../constants/landCover';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { PageHeader } from '../components/ui/PageHeader';
import { Skeleton } from '../components/ui/Skeleton';
import { SearchInput, Toolbar, ToolbarToggle } from '../components/ui/Toolbar';
import { useFieldTasks } from './useFieldTasks';

export function DeliveryCenterPage() {
  const [search, setSearch] = useState('');
  const [approvedOnly, setApprovedOnly] = useState(false);
  const tasks = useFieldTasks();
  const available = (tasks.data ?? []).filter((task) => canViewTaskPolygons(task) && task.current_version > 0);
  const keyword = search.trim().toLowerCase();
  const filtered = available.filter((task) => (!approvedOnly || task.status === 'done') &&
    (!keyword || [task.name, task.description, task.assignee, task.owner.username].some((field) => field?.toLowerCase().includes(keyword))));

  let content: ReactNode;
  if (tasks.isPending) {
    content = (
      <div className="space-y-2" role="status" aria-label="正在读取调查成果">
        {[0, 1, 2].map((index) => (
          <div key={index} className="rounded-xl border border-line bg-surface p-3.5">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="mt-2 h-3 w-1/2" />
          </div>
        ))}
        <span className="sr-only">正在读取调查成果…</span>
      </div>
    );
  } else if (tasks.isError) {
    content = (
      <div role="alert">
        <EmptyState
          icon={<AlertCircle className="h-6 w-6" />}
          title="交付清单加载失败"
          description={tasks.error instanceof Error ? tasks.error.message : '请稍后重试'}
          action={
            <Button variant="secondary" size="sm" onClick={() => void tasks.refetch()}>
              重试
            </Button>
          }
        />
      </div>
    );
  } else if (!filtered.length) {
    // 区分"库里就没有成果"和"筛选筛没了"：前者说清楚怎么才会出现，后者给一键清除。
    const noData = available.length === 0;
    content = (
      <EmptyState
        icon={<Inbox className="h-6 w-6" />}
        title={noData ? '还没有可交付的调查成果' : '没有匹配的调查成果'}
        description={
          noData
            ? '任务在完成推理、产生至少一个版本后才会出现在这里；已通过审核的成果可以直接下载。'
            : '当前筛选条件下没有可交付的成果。清除筛选可查看全部调查任务。'
        }
        action={
          noData ? (
            <Button variant="secondary" size="sm" onClick={() => void tasks.refetch()}>
              刷新
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSearch('');
                setApprovedOnly(false);
              }}
            >
              清除筛选
            </Button>
          )
        }
      />
    );
  } else {
    content = (
      <ul className="space-y-2">
        {filtered.map((task) => <li className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3.5" key={task.id}>
          <div className="min-w-0">
            <h2 className="break-words text-sm font-semibold leading-5 text-ink">{task.name}</h2>
            <p className="mt-1 text-xs text-ink-3">v{task.current_version} · {task.image_count} 景影像 · {task.assignee ?? task.owner.username}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className={'inline-flex items-center gap-1 text-xs ' + (task.status === 'done' ? 'text-success' : 'text-ink-2')}>
              {task.status === 'done' ? <><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />已通过审核</> : <><FileArchive className="h-3.5 w-3.5" aria-hidden />工作稿</>}
            </span>
            <Link to={`/tasks/${task.id}/delivery`} className="inline-flex h-8 items-center gap-1 rounded border border-line-strong px-2.5 text-xs text-ink-2 hover:bg-raised">
              打开交付 <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </li>)}
      </ul>
    );
  }

  return (
    <main className="mx-auto w-full max-w-[1680px] px-5 py-5 lg:px-8">
      <PageHeader
        icon={<Archive className="h-5 w-5" />}
        title="成果交付"
        count={`${filtered.length} 项`}
        description="查找工作稿和已审核成果，按版本下载 GIS 图斑、面积表、报告、质检图层与交付清单。"
        actions={
          <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void tasks.refetch()}>
            刷新
          </Button>
        }
      />

      <Toolbar
        left={
          <>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="任务名称、描述或责任人"
              aria-label="搜索任务"
              className="w-full sm:w-72"
            />
            <ToolbarToggle checked={approvedOnly} onChange={setApprovedOnly} label="只看已通过审核" />
          </>
        }
      />

      <div className="mt-3">{content}</div>
    </main>
  );
}
