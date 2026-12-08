import { useState } from 'react';
import { Archive, ArrowUpRight, CheckCircle2, FileArchive, Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { canViewTaskPolygons } from '../constants/landCover';
import { useFieldTasks } from './useFieldTasks';
import './surveyWorkspace.css';

export function DeliveryCenterPage() {
  const [search, setSearch] = useState('');
  const [approvedOnly, setApprovedOnly] = useState(false);
  const tasks = useFieldTasks();
  const available = (tasks.data ?? []).filter((task) => canViewTaskPolygons(task) && task.current_version > 0);
  const keyword = search.trim().toLowerCase();
  const filtered = available.filter((task) => (!approvedOnly || task.status === 'done') &&
    (!keyword || [task.name, task.description, task.assignee, task.owner.username].some((field) => field?.toLowerCase().includes(keyword))));

  return <main className="survey-workspace mx-auto w-full max-w-[1300px] space-y-4 p-4 md:p-6">
    <header className="survey-header">
      <div className="survey-heading"><div className="flex items-center gap-3">
        <span className="survey-tool-icon"><Archive size={22}/></span><h1>成果交付</h1>
      </div></div>
      <p className="text-sm text-slate-600">查找工作稿和已审核成果，按版本下载 GIS 图斑、面积表、报告、质检图层与交付清单。</p>
    </header>
    <section className="survey-panel rounded border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="grid w-full max-w-md gap-1 text-sm">搜索任务
          <div className="flex items-center gap-2 rounded border border-slate-300 px-3">
            <Search size={16} aria-hidden="true" />
            <input className="min-h-9 w-full rounded bg-transparent text-sm" placeholder="任务名称、描述或责任人"
              value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
        </label>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={approvedOnly} onChange={(event) => setApprovedOnly(event.target.checked)} />只看已通过审核
        </label>
      </div>
    </section>
    {tasks.error && <p role="alert" className="text-sm text-red-700">{tasks.error.message}</p>}
    {tasks.isPending && <p role="status" className="text-sm text-slate-600">正在读取调查成果…</p>}
    {tasks.isSuccess && !filtered.length && <p className="survey-panel rounded border border-slate-200 p-4 text-sm">当前条件下没有可交付的调查成果。</p>}
    <ul className="space-y-2">
      {filtered.map((task) => <li className="survey-panel flex flex-wrap items-center justify-between gap-3 rounded border border-slate-200 bg-white px-4 py-3" key={task.id}>
        <div className="min-w-0">
          <h2 className="break-words font-semibold">{task.name}</h2>
          <p className="mt-1 text-xs text-slate-600">v{task.current_version} · {task.image_count} 景影像 · {task.assignee ?? task.owner.username}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className={'inline-flex items-center gap-1 ' + (task.status === 'done' ? 'text-emerald-700' : 'text-slate-600')}>
            {task.status === 'done' ? <><CheckCircle2 size={15} />已通过审核</> : <><FileArchive size={15} />工作稿</>}
          </span>
          <Link to={`/tasks/${task.id}/delivery`} className="inline-flex items-center gap-1 rounded border border-slate-300 px-3 py-2 hover:border-[#1B4965]">
            打开交付 <ArrowUpRight size={15} />
          </Link>
        </div>
      </li>)}
    </ul>
  </main>;
}
