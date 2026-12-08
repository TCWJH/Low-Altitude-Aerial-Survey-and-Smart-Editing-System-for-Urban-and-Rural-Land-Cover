import { useState, type DragEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarRange, ChevronLeft, ChevronRight, ClipboardList, Clock3, Download, GripVertical, ListTodo, UsersRound } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiClient } from '../api/client';
import { USE_MOCK } from '../api/endpoints';
import { fieldwork, type FieldCategory, type FieldCheck } from '../api/fieldwork';
import { useAuthStore } from '../stores/authStore';
import { csvCell, saveFieldFile } from './useFieldTasks';
import './surveyWorkspace.css';

type Slot = Pick<FieldCheck, 'id' | 'task_id' | 'task_name' | 'title' | 'category' | 'priority' | 'status'
  | 'revision' | 'assignee_id' | 'assignee_name' | 'due_date' | 'overdue'> & { task_access: boolean };
interface Board {
  today: string;
  week_start: string;
  week_end: string;
  items: Slot[];
}

const panel = 'survey-panel min-w-0 rounded border border-slate-200 bg-white p-4 md:p-5';
const control = 'min-h-9 rounded border border-slate-300 bg-transparent px-2 text-sm';
const button = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded border border-slate-300 px-2.5 text-sm hover:bg-slate-50 disabled:opacity-50';
const primary = button + ' border-[#1B4965] bg-[#1B4965] text-white hover:bg-[#163e58]';
const statusNames = { pending: '待核查', confirmed: '已证实', dismissed: '未见异常' } as const;
const categories: Record<FieldCategory, string> = {
  land_change: '地表变化', farmland: '耕地巡查', water: '水域巡查', built_up: '建设用地', other: '其他',
};
const dayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const lastWeek = '9999-12-20';

function addDays(date: string, days: number) {
  const value = new Date(date + 'T12:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function taskLink(item: Slot) {
  const params = new URLSearchParams({ check: item.id });
  if (item.task_access) params.set('task', item.task_id);
  else params.set('view', 'mine');
  return '/field-checks?' + params.toString();
}

function Ticket({ item, editing, busy, onEdit, onSchedule, onDrag, onDragEnd }: {
  item: Slot;
  editing: boolean;
  busy: boolean;
  onEdit: () => void;
  onSchedule: (date: string | null) => void;
  onDrag: (event: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const editable = item.task_access && item.status === 'pending';
  return <li className={'survey-panel min-w-0 rounded border border-slate-200 border-l-[3px] bg-white p-2.5 ' +
    (item.overdue ? 'border-l-[#c54454]' : item.priority === 'high' && item.status === 'pending' ? 'border-l-[#b57632]' : 'border-l-[#26758b]')}>
    <div className="flex min-w-0 items-start gap-1">
      {editable && <span role="presentation" draggable={!busy} title="拖动以调整截止日"
        className="cursor-grab pr-0.5 text-slate-500 active:cursor-grabbing" onDragStart={onDrag} onDragEnd={onDragEnd}>
        <GripVertical size={14} />
      </span>}
      <div className="min-w-0">
        <Link className="break-words text-sm font-semibold hover:underline" to={taskLink(item)}>{item.title}</Link>
        <p className="mt-0.5 break-words text-xs text-slate-600">{item.task_name}</p>
      </div>
    </div>
    <p className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-600">
      <span>{item.assignee_name ?? '未分派'}</span>
      {item.status !== 'pending' && <span>{statusNames[item.status]}</span>}
      {item.overdue && <strong className="text-red-700">逾期</strong>}
      {item.overdue && item.due_date && <time dateTime={item.due_date}>{item.due_date}</time>}
      {item.priority === 'high' && item.status === 'pending' && <span className="text-amber-700">优先</span>}
    </p>
    {editable && <button type="button" className="mt-2 text-xs font-medium text-[var(--gis-accent)] hover:underline"
      onClick={onEdit} aria-expanded={editing} disabled={busy}>{editing ? '收起改期' : item.due_date ? '改期' : '安排日期'}</button>}
    {editing && <form className="mt-2 grid gap-2" onSubmit={(event) => {
      event.preventDefault();
      const date = String(new FormData(event.currentTarget).get('date') || '');
      onSchedule(date || null);
    }}>
      <input type="date" aria-label="新的截止日" name="date" defaultValue={item.due_date ?? ''} min="0001-01-01" max="9999-12-31"
        className="h-8 w-full min-w-0 rounded border border-slate-300 bg-transparent px-1 text-xs" />
      <p className="text-xs text-slate-600">空日期表示待排期</p>
      <button type="submit" className={button} disabled={busy}>保存日期</button>
    </form>}
  </li>;
}

function workload(items: Slot[]) {
  const byPerson = new Map<string, { key: string; name: string; week: number; overdue: number; unscheduled: number }>();
  for (const item of items) {
    if (item.status !== 'pending') continue;
    const key = item.assignee_id ?? 'unassigned';
    const member = byPerson.get(key) ?? { key, name: item.assignee_name ?? '未分派', week: 0, overdue: 0, unscheduled: 0 };
    if (item.overdue) member.overdue++;
    else if (item.due_date === null) member.unscheduled++;
    else member.week++;
    byPerson.set(key, member);
  }
  return [...byPerson.values()].map((member) => ({ ...member, total: member.week + member.overdue + member.unscheduled }))
    .sort((a, b) => b.overdue - a.overdue || b.total - a.total || a.name.localeCompare(b.name, 'zh-CN'));
}

export function FieldDispatchBoardPage() {
  const user = useAuthStore((state) => state.user);
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const requested = params.get('week_start') ?? '';
  const [owner, setOwner] = useState('all');
  const [includeDone, setIncludeDone] = useState(true);
  const [editing, setEditing] = useState('');
  const [dragged, setDragged] = useState<Slot | null>(null);
  const [hoverDate, setHoverDate] = useState('');
  const [notice, setNotice] = useState('');
  const board = useQuery({
    queryKey: ['field-dispatch-board', user?.id, requested],
    queryFn: async () => (await apiClient.get<Board>('/field-dispatch/board', {
      params: requested ? { week_start: requested } : undefined,
    })).data,
    enabled: Boolean(user) && !USE_MOCK,
  });
  const schedule = useMutation({
    mutationFn: ({ item, date }: { item: Slot; date: string | null }) => fieldwork.dispatch(item, item.assignee_id, date),
    onSuccess: (updated) => {
      setEditing('');
      setNotice(updated.due_date ? `已将「${updated.title}」安排到 ${updated.due_date}。` : `已将「${updated.title}」移入待排期。`);
    },
    onSettled: (_result, _error, { item }) => {
      void cache.invalidateQueries({ queryKey: ['field-dispatch-board'] });
      void cache.invalidateQueries({ queryKey: ['field-checks', item.task_id] });
      void cache.invalidateQueries({ queryKey: ['field-assigned'] });
      void cache.invalidateQueries({ queryKey: ['operations-overview'] });
    },
  });
  if (USE_MOCK) return <main className="survey-workspace p-6"><h1 className="text-xl font-semibold">巡查调度</h1><p className="mt-2 text-sm">连接实际项目服务即可查看排期。</p></main>;

  const data = board.data;
  const all = data?.items ?? [];
  const owners = [...new Map(all.filter((item) => item.assignee_id !== null)
    .map((item) => [item.assignee_id!, item.assignee_name ?? '已分派'])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'));
  const filtered = all.filter((item) => owner === 'all'
    || (owner === 'mine' ? item.assignee_id === user?.id : owner === 'unassigned' ? item.assignee_id === null : item.assignee_id === owner));
  const dates = data ? dayNames.map((_, i) => addDays(data.week_start, i)) : [];
  const weekItems = filtered.filter((item) => item.due_date !== null && data
    && item.due_date >= data.week_start && item.due_date <= data.week_end);
  const visibleWeek = includeDone ? weekItems : weekItems.filter((item) => item.status === 'pending');
  const unscheduled = filtered.filter((item) => item.due_date === null);
  const outside = filtered.filter((item) => item.overdue && !weekItems.includes(item));
  const members = workload(filtered);
  const maxLoad = Math.max(1, ...members.map((member) => member.total));

  function scheduleItem(item: Slot, date: string | null) {
    if (!item.task_access || item.status !== 'pending' || schedule.isPending) return;
    setNotice('');
    if (date === item.due_date) {
      setEditing('');
      return;
    }
    schedule.mutate({ item, date });
  }

  function clearDrag() {
    setDragged(null);
    setHoverDate('');
  }
  function dropOn(date: string | null) {
    return {
      onDragOver: (event: DragEvent) => {
        if (!dragged) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setHoverDate(date ?? 'unscheduled');
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHoverDate('');
      },
      onDrop: (event: DragEvent) => {
        if (!dragged) return;
        event.preventDefault();
        scheduleItem(dragged, date);
        clearDrag();
      },
    };
  }
  function ticket(item: Slot) {
    return <Ticket key={item.id} item={item} editing={editing === item.id} busy={schedule.isPending}
      onEdit={() => setEditing(editing === item.id ? '' : item.id)}
      onSchedule={(value) => scheduleItem(item, value)}
      onDrag={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', item.id);
        setDragged(item);
      }}
      onDragEnd={clearDrag} />;
  }
  function changeWeek(value?: string) {
    setEditing('');
    clearDrag();
    setNotice('');
    schedule.reset();
    setParams(value ? { week_start: value } : {});
  }
  function exportWeek() {
    if (!data) return;
    const records = [...visibleWeek, ...outside, ...unscheduled].map((item) => [
      item.task_name, item.title, categories[item.category], item.assignee_name ?? '',
      item.due_date ?? '', statusNames[item.status], item.priority === 'high' ? '优先' : '常规', item.overdue ? '是' : '否',
    ].map(csvCell).join(','));
    saveFieldFile('﻿调查任务,巡查点,类别,责任人,截止日,状态,优先级,逾期\r\n' + records.join('\r\n'),
      `巡查排期-${data.week_start}.csv`, 'text/csv;charset=utf-8');
  }

  return <div className="survey-workspace mx-auto w-full max-w-[1500px] space-y-4 p-4 md:p-6">
    <header className="survey-header">
      <div className="survey-breadcrumb"><Link to="/field-checks">外业巡查</Link><span aria-hidden="true">/</span><span>巡查调度</span></div>
      <div className="survey-heading">
        <div className="flex items-center gap-3"><span className="survey-tool-icon"><CalendarRange size={22}/></span><h1>巡查调度</h1></div>
        <button type="button" className={button} disabled={!visibleWeek.length && !outside.length && !unscheduled.length}
          onClick={exportWeek}><Download size={15}/>导出排期 CSV</button>
      </div>
      <p className="text-sm text-slate-600">查看一周内的核查安排和各责任人的待办。拖动卡片的手柄或使用卡片上的改期按钮调整截止日。</p>
    </header>

    <div className={panel + ' flex flex-wrap items-end gap-3'}>
      <div className="grid gap-1">
        <span className="text-xs font-medium text-slate-600">排期周</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={button + ' h-9'} aria-label="上一周"
            disabled={schedule.isPending || !data || data.week_start <= '0001-01-01'}
            onClick={() => data && changeWeek(addDays(data.week_start, -7))}><ChevronLeft size={18}/></button>
          <input type="date" aria-label="选择排期周中的日期" className={control} min="0001-01-01" max="9999-12-26"
            value={data?.week_start ?? requested} disabled={schedule.isPending}
            onChange={(event) => {
              if (event.target.value && event.target.validity.valid) changeWeek(event.target.value);
            }} />
          <button type="button" className={button + ' h-9'} aria-label="下一周"
            disabled={schedule.isPending || !data || data.week_start >= lastWeek}
            onClick={() => data && changeWeek(addDays(data.week_start, 7))}><ChevronRight size={18}/></button>
          <button type="button" className={button + ' h-9'} disabled={schedule.isPending} onClick={() => changeWeek()}>回到本周</button>
        </div>
      </div>
      <label className="grid gap-1 text-xs font-medium text-slate-600">责任人
        <select className={control} value={owner} onChange={(event) => setOwner(event.target.value)}>
          <option value="all">全部责任人</option>
          <option value="mine">分派给我</option>
          <option value="unassigned">未分派</option>
          {owner !== 'all' && owner !== 'mine' && owner !== 'unassigned' && !owners.some(([id]) => id === owner) &&
            <option value={owner}>所选责任人（本周无安排）</option>}
          {owners.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input type="checkbox" checked={includeDone} onChange={(event) => setIncludeDone(event.target.checked)}/>显示已处理
      </label>
      {data && <span className="ml-auto text-xs text-slate-600">{data.week_start} 至 {data.week_end} · 北京时间</span>}
    </div>
    {board.error && <p role="alert" className="text-sm text-red-700">{board.error.message}</p>}
    {schedule.error && <p role="alert" className="text-sm text-red-700">{schedule.error.message}</p>}
    {notice && <p role="status" className="text-sm text-teal-800">{notice}</p>}
    {board.isPending && <p role="status" className="text-sm text-slate-600">正在读取排期与待办…</p>}
    {data && <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {([
          { label: '周内待核查', count: weekItems.filter((item) => item.status === 'pending').length, icon: CalendarRange },
          { label: '周内已处理', count: weekItems.filter((item) => item.status !== 'pending').length, icon: ClipboardList },
          { label: '逾期待核查', count: filtered.filter((item) => item.overdue).length, icon: Clock3 },
          { label: '待排期', count: unscheduled.length, icon: ListTodo },
        ]).map(({ label, count, icon: Icon }) => <section key={label} className={panel + ' flex items-center gap-3'}>
          <span className="survey-tool-icon shrink-0"><Icon size={19}/></span>
          <div><h2 className="text-xs text-slate-600">{label}</h2><strong className="text-2xl font-semibold">{count}</strong></div>
        </section>)}
      </div>
      <section className={panel + ' space-y-3'}>
        <h2 className="font-semibold">一周排程</h2>
        <div className="overflow-x-auto pb-2" tabIndex={0} aria-label="按日期浏览巡查排期">
          <div className="grid min-w-[1080px] grid-cols-7 gap-2">
            {dates.map((date, i) => {
              const rows = visibleWeek.filter((item) => item.due_date === date);
              const today = date === data.today;
              return <section key={date} {...dropOn(date)} aria-label={`${date} 排期`}
                className={'min-h-52 rounded border bg-slate-50 px-2 pb-2 ' + (hoverDate === date ? 'border-[#327f94] ring-1 ring-[#327f94]'
                  : today ? 'border-[#75abb8]' : 'border-slate-200')}>
                <div className="mb-2 flex items-start justify-between gap-1 border-b border-slate-200 py-2">
                  <div><h3 className="font-medium">{dayNames[i]} <time dateTime={date}>{date.slice(5).replace('-', '/')}</time></h3>
                    {today && <p className="text-xs text-teal-800">今天</p>}</div>
                  <span className="text-xs text-slate-600">{rows.length} 点</span>
                </div>
                {rows.length > 0 ? <ul className="space-y-2">{rows.map(ticket)}</ul>
                  : <p className="px-1 py-2 text-xs text-slate-600">无安排</p>}
              </section>;
            })}
          </div>
        </div>
      </section>
      <div className="grid gap-4 lg:grid-cols-3">
        <section className={panel + ' space-y-3'} {...dropOn(null)} data-drop-area="unscheduled">
          <h2 className="font-semibold">待排期（{unscheduled.length}）</h2>
          <div className={hoverDate === 'unscheduled' ? 'rounded ring-1 ring-[#327f94]' : ''}>
            {unscheduled.length > 0 ? <ul className="space-y-2">{unscheduled.map(ticket)}</ul> : <p className="min-h-10 py-2 text-sm text-slate-600">暂无待排期事项</p>}
          </div>
        </section>
        <section className={panel + ' space-y-3'}>
          <h2 className="font-semibold">周外逾期（{outside.length}）</h2>
          {outside.length > 0 ? <ul className="space-y-2">{outside.map(ticket)}</ul> : <p className="text-sm text-slate-600">暂无周外逾期事项</p>}
        </section>
        <section className={panel + ' space-y-3'}>
          <h2 className="flex items-center gap-2 font-semibold"><UsersRound size={17}/>责任人待办</h2>
          {members.length === 0 && <p className="text-sm text-slate-600">当前没有待办事项</p>}
          <ul className="space-y-3">
            {members.map((member) => <li key={member.key} className="space-y-1.5">
              <div className="flex items-start justify-between gap-2 text-sm"><strong className="min-w-0 break-all">{member.name}</strong><span>{member.total} 点</span></div>
              <div className="survey-coverage flex rounded" aria-hidden="true">
                <span style={{ width: `${member.overdue / maxLoad * 100}%`, background: '#c54454' }}/>
                <span style={{ width: `${member.week / maxLoad * 100}%`, background: '#26758b' }}/>
                <span style={{ width: `${member.unscheduled / maxLoad * 100}%`, background: '#aa8954' }}/>
              </div>
              <p className="text-xs text-slate-600">逾期 {member.overdue} · 周内未逾期 {member.week} · 待排期 {member.unscheduled}</p>
            </li>)}
          </ul>
        </section>
      </div>
    </>}
  </div>;
}
