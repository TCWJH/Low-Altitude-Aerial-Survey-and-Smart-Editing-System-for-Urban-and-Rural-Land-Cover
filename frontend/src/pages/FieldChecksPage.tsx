import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleMarker, Tooltip } from 'react-leaflet';
import { CalendarRange, ClipboardList, Download, MapPinPlus } from 'lucide-react';
import { createSearchParams, Link, useSearchParams } from 'react-router-dom';
import { buildingsApi } from '../api/buildings';
import { fieldwork, type FieldCategory, type FieldCheck, type FieldDraft, type FieldStatus } from '../api/fieldwork';
import { imagesApi, USE_MOCK } from '../api/endpoints';
import { SurveyMap } from '../components/SurveyMap';
import { EmptyState } from '../components/ui/EmptyState';
import { useAuthStore } from '../stores/authStore';
import type { Task } from '../types/api';
import { makeBuildingFieldDraft } from '../utils/buildingFieldDraft';
import { csvCell, saveFieldFile, useFieldTasks } from './useFieldTasks';
import './surveyWorkspace.css';

// Leaflet 的 SVG 图层只认具体色值，SVG 属性不支持 var()，所以运行时读取 token。
const gisColor = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const panel = 'survey-panel rounded border border-line bg-surface p-4 md:p-5';
const input = 'min-h-9 w-full rounded border border-line-strong bg-transparent px-2 text-sm';
const button = 'inline-flex min-h-8 items-center gap-1.5 rounded border border-line-strong px-2.5 text-sm disabled:opacity-50';
const primary = button + ' border-accent bg-accent text-on-accent';
const statusNames: Record<FieldStatus, string> = { pending: '待核查', confirmed: '已证实', dismissed: '未见异常' };
const statusTokens: Record<FieldStatus, string> = { pending: '--gis-warning', confirmed: '--gis-success', dismissed: '--gis-ink-muted' };
const categories: Record<FieldCategory, string> = { land_change: '地表变化', farmland: '耕地巡查', water: '水域巡查', built_up: '建设用地', other: '其他' };
type StatusFilter = FieldStatus | 'all' | 'overdue';

function StatusSelect({ filter, onChange }: { filter: StatusFilter; onChange: (value: StatusFilter) => void }) {
  return <label className="grid gap-1 text-sm">按状态筛选
    <select className={input} value={filter} onChange={(e) => onChange(e.target.value as StatusFilter)}>
      <option value="all">全部状态</option>
      <option value="overdue">已逾期</option>
      {Object.entries(statusNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>;
}

function matchesStatus(check: FieldCheck, filter: StatusFilter) {
  return filter === 'all' || (filter === 'overdue' ? check.overdue : check.status === filter);
}

function DispatchFields({ assignee, onAssignee, due, onDue, priorName }: {
  assignee: string; onAssignee: (value: string) => void; due: string; onDue: (value: string) => void;
  priorName?: string | null;
}) {
  const surveyors = useQuery({ queryKey: ['dispatch-surveyors'], queryFn: fieldwork.surveyors });
  const missing = assignee && !surveyors.data?.some((user) => user.id === assignee);
  return <div className="grid gap-2 sm:grid-cols-2">
    <label className="grid min-w-0 gap-1 text-sm">巡查责任人
      <select className={input} value={assignee} onChange={(e) => onAssignee(e.target.value)}>
        <option value="">暂不分派</option>
        {missing && <option value={assignee}>{priorName ?? '原责任人'}</option>}
        {surveyors.data?.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
      </select>
    </label>
    <label className="grid min-w-0 gap-1 text-sm">巡查截止日
      <input type="date" className={input} value={due} onChange={(e) => onDue(e.target.value)} max="9999-12-31" />
    </label>
    {surveyors.error && <p className="text-xs text-danger sm:col-span-2" role="alert">无法读取调查员：{surveyors.error.message}</p>}
  </div>;
}

function DispatchLine({ item }: { item: FieldCheck }) {
  return <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-2">
    <span>{item.assignee_name ?? '未分派'}</span>
    {item.due_date && <span>截止 <time dateTime={item.due_date}>{item.due_date}</time></span>}
    {item.overdue && <span className="font-medium text-danger">已逾期</span>}
  </span>;
}

function CheckDetails({ item, manage = false }: { item: FieldCheck; manage?: boolean }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState(item.status);
  const [note, setNote] = useState(item.conclusion ?? '');
  const [assignee, setAssignee] = useState(item.assignee_id ?? '');
  const [due, setDue] = useState(item.due_date ?? '');
  const history = useQuery({
    queryKey: ['field-check-history', item.task_id, item.id, item.revision],
    queryFn: () => fieldwork.history(item.task_id, item.id),
  });
  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['field-checks', item.task_id] });
    void queryClient.invalidateQueries({ queryKey: ['field-assigned'] });
    void queryClient.invalidateQueries({ queryKey: ['operations-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['field-dispatch-board'] });
  }
  function replace(updated: FieldCheck) {
    queryClient.setQueryData<FieldCheck[]>(['field-checks', item.task_id],
      (old) => old?.map((row) => row.id === updated.id ? updated : row));
    refresh();
  }
  function handleWriteError(error: Error) {
    if ('status' in error && (error.status === 409 || error.status === 404)) refresh();
  }
  const save = useMutation({
    mutationFn: () => fieldwork.update(item.task_id, item, status, note),
    onSuccess: replace,
    onError: handleWriteError,
  });
  const dispatch = useMutation({
    mutationFn: () => fieldwork.dispatch(item, assignee || null, due || null),
    onSuccess: replace,
    onError: handleWriteError,
  });
  const writing = save.isPending || dispatch.isPending;
  return <section className="space-y-2 rounded border border-line p-3">
    <h3 className="font-semibold">{item.title}</h3>
    <p className="text-sm text-ink-2">{categories[item.category]} · 来源 v{item.task_version} · {item.priority === 'high' ? '优先核查' : '常规'}</p>
    <p className="font-mono text-xs">{item.point[0].toFixed(7)}, {item.point[1].toFixed(7)}</p>
    <DispatchLine item={item}/>
    {item.detail && <p className="whitespace-pre-wrap break-words text-sm">{item.detail}</p>}
    {manage && <form className="space-y-2 border-t border-line pt-2" onSubmit={(e) => { e.preventDefault(); dispatch.mutate(); }}>
      <DispatchFields assignee={assignee} onAssignee={setAssignee} due={due} onDue={setDue} priorName={item.assignee_name} />
      <button className={button} disabled={writing || (assignee === (item.assignee_id ?? '') && due === (item.due_date ?? ''))}>
        保存分派
      </button>
      {dispatch.error && <p role="alert" className="text-sm text-danger">{dispatch.error.message}</p>}
    </form>}
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="grid gap-1 text-sm">巡查状态
        <select className={input} value={status} onChange={(e) => setStatus(e.target.value as FieldStatus)}>
          {Object.entries(statusNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">现场结论
        <textarea rows={3} className={input} required={status !== 'pending'} value={note} maxLength={1000}
          onChange={(event) => setNote(event.target.value)} placeholder="记录地物现状、测量值或后续处理" />
      </label>
      <button className={primary} disabled={writing || (status === item.status && note === (item.conclusion ?? ''))}>保存现场结论</button>
    </form>
    {save.error && <p role="alert" className="text-sm text-danger">{save.error.message}</p>}
    <details className="text-xs text-ink-2">
      <summary className="cursor-pointer">处理记录（{history.data?.length ?? '…'}）</summary>
      {history.error && <p role="alert">{history.error.message}</p>}
      <ol className="mt-2 space-y-2">
        {history.data?.map((event) => <li key={event.revision}>
          <span className="font-medium">{statusNames[event.status]} · {event.changed_by ?? '账号已移除'}</span>
          {' · '}{new Date(event.changed_at).toLocaleString('zh-CN')}
          <p>{event.assignee_name ?? '未分派'}{event.due_date && ` · 截止 ${event.due_date}`}</p>
          {event.conclusion && <p className="mt-0.5 whitespace-pre-wrap break-words">{event.conclusion}</p>}
        </li>)}
      </ol>
    </details>
  </section>;
}

function saveChecksCsv(list: FieldCheck[]) {
  const rows = list.map((item) => [item.task_name, item.title, categories[item.category], statusNames[item.status],
    item.priority === 'high' ? '优先' : '常规', item.point[0].toFixed(7), item.point[1].toFixed(7), item.detail,
    item.conclusion ?? '', String(item.task_version), item.updated_by ?? '', item.assignee_name ?? '',
    item.due_date ?? '', item.overdue ? '是' : '否',
  ].map(csvCell).join(','));
  saveFieldFile('\uFEFF调查任务,标题,类别,状态,优先级,经度,纬度,巡查说明,现场结论,来源版本,经办人,责任人,截止日,逾期\r\n' + rows.join('\r\n'),
    '外业巡查清单.csv', 'text/csv;charset=utf-8');
}

function CheckWorkspace({ task, initialCheck, initialDraft, onDraftClosed }: {
  task: Task; initialCheck: string; initialDraft?: FieldDraft; onDraftClosed?: (check?: FieldCheck) => void;
}) {
  const queryClient = useQueryClient();
  const items = useQuery({ queryKey: ['field-checks', task.id], queryFn: () => fieldwork.list(task.id) });
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [active, setActive] = useState(initialCheck);
  const [choosing, setChoosing] = useState(Boolean(initialDraft));
  const [point, setPoint] = useState<[number, number] | null>(initialDraft?.point ?? null);
  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [category, setCategory] = useState<FieldCategory>(initialDraft?.category ?? 'farmland');
  const [priority, setPriority] = useState<FieldDraft['priority']>(initialDraft?.priority ?? 'normal');
  const [detail, setDetail] = useState(initialDraft?.detail ?? '');
  const [assignee, setAssignee] = useState('');
  const [due, setDue] = useState('');
  const selected = items.data?.find((item) => item.id === active);
  const list = (items.data ?? []).filter((item) => matchesStatus(item, filter));
  const create = useMutation({
    mutationFn: (draft: FieldDraft) => fieldwork.create(task.id, draft),
    onSuccess: (row) => {
      void queryClient.invalidateQueries({ queryKey: ['field-checks', task.id] });
      void queryClient.invalidateQueries({ queryKey: ['field-assigned'] });
      void queryClient.invalidateQueries({ queryKey: ['operations-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['field-dispatch-board'] });
      setActive(row.id);
      setFilter('all');
      setChoosing(false);
      setPoint(null);
      setTitle('');
      setDetail('');
      setAssignee('');
      setDue('');
      onDraftClosed?.(row);
    },
  });
  return <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
    <section className={panel + ' min-w-0 space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">巡查点地图</h2>
        <button type="button" className={button} disabled={create.isPending} onClick={() => {
          if (choosing && initialDraft && onDraftClosed) { onDraftClosed(); return; }
          setChoosing(!choosing); setPoint(null); setActive(''); create.reset();
        }}><MapPinPlus size={15}/>{choosing ? (initialDraft ? '取消建筑核查草稿' : '取消取点') : '在地图取点'}</button>
      </div>
      <SurveyMap task={task} focusPoint={selected?.point ?? (choosing ? initialDraft?.point : undefined)} onPoint={choosing ? setPoint : undefined}>
        {list.map((item) => <CircleMarker key={item.id} center={[item.point[1], item.point[0]]}
          radius={item.id === active ? 10 : 7} bubblingMouseEvents={false}
          pathOptions={{ color: gisColor('--gis-on-accent'), weight: 2, fillColor: gisColor(item.overdue ? '--gis-danger' : statusTokens[item.status]), fillOpacity: 1 }}
          eventHandlers={{ click: () => { setActive(item.id); setChoosing(false); setPoint(null); } }}>
          <Tooltip>{item.title} · {item.overdue ? '已逾期' : statusNames[item.status]}</Tooltip>
        </CircleMarker>)}
        {point && <CircleMarker center={[point[1], point[0]]} radius={8} interactive={false}
          pathOptions={{ color: gisColor('--gis-on-accent'), weight: 2, fillColor: gisColor('--gis-accent'), fillOpacity: 1 }} />}
      </SurveyMap>
      {choosing && <form className="grid gap-2 rounded border border-line p-3 sm:grid-cols-2" onSubmit={(e) => {
        e.preventDefault();
        if (point && title.trim() && !create.isPending) create.mutate({ title, point, category, detail, priority,
          assignee_id: assignee || null, due_date: due || null });
      }}>
        {initialDraft && <h3 className="text-sm font-semibold sm:col-span-2">建筑核查草稿</h3>}
        <p className="text-sm sm:col-span-2">{point ? `选中 ${point[0].toFixed(7)}, ${point[1].toFixed(7)}` : '请点击影像上的巡查位置。'}</p>
        <label className="grid gap-1 text-sm sm:col-span-2">巡查标题
          <input className={input} required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">巡查类别
          <select className={input} value={category} onChange={(e) => setCategory(e.target.value as FieldCategory)}>
            {Object.entries(categories).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">优先级
          <select className={input} value={priority} onChange={(e) => setPriority(e.target.value as FieldDraft['priority'])}>
            <option value="normal">常规</option><option value="high">优先</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm sm:col-span-2">巡查说明
          <textarea rows={2} className={input} value={detail} maxLength={1000} onChange={(e) => setDetail(e.target.value)} />
        </label>
        <div className="sm:col-span-2"><DispatchFields assignee={assignee} onAssignee={setAssignee} due={due} onDue={setDue}/></div>
        <div><button className={primary} disabled={!point || !title.trim() || create.isPending}>保存巡查点</button></div>
        {create.error && <p role="alert" className="text-sm text-danger sm:col-span-2">{create.error.message}</p>}
      </form>}
    </section>
    <section className={panel + ' space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">巡查清单</h2>
        <button type="button" className={button} onClick={() => saveChecksCsv(list)} disabled={!list.length}><Download size={14} />导出 CSV</button>
      </div>
      <StatusSelect filter={filter} onChange={(value) => { setFilter(value); setActive(''); }} />
      {items.isLoading && <p role="status" className="text-sm">正在读取巡查点…</p>}
      {items.error && <p role="alert" className="text-sm text-danger">{items.error.message}</p>}
      {items.isSuccess && !list.length && <p className="text-sm text-ink-2">当前没有巡查点。</p>}
      <div className="max-h-52 space-y-1 overflow-y-auto">
        {list.map((row) => <button type="button" key={row.id} aria-pressed={row.id === active} onClick={() => setActive(row.id)}
          className={button + ' flex w-full justify-between py-1.5 text-left ' + (row.id === active ? 'bg-subtle ring-1 ring-accent' : '')}>
          <span className="grid gap-1"><span className="break-all">{row.title}</span><DispatchLine item={row}/></span>
          <span className="shrink-0 text-xs text-ink-2">{row.priority === 'high' ? '优先 · ' : ''}{statusNames[row.status]}</span>
        </button>)}
      </div>
      {selected && <CheckDetails key={selected.id + ':' + selected.revision} item={selected} manage />}
    </section>
  </div>;
}

function AssignedWorkspace({ available, selectedId, select, openTask }: {
  available: Set<string>; selectedId: string; select: (id: string) => void; openTask: (item: FieldCheck) => void;
}) {
  const user = useAuthStore((state) => state.user);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const query = useQuery({
    queryKey: ['field-assigned', user?.id],
    queryFn: fieldwork.assigned,
    enabled: !!user,
  });
  const items = query.data ?? [];
  const list = items.filter((row) => matchesStatus(row, filter));
  const selected = list.find((row) => row.id === selectedId);
  return <div className="grid items-start gap-4 lg:grid-cols-[1fr_1fr]">
    <section className={panel + ' space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">我的巡查清单</h2>
        <button type="button" className={button} disabled={!list.length} onClick={() => saveChecksCsv(list)}>
          <Download size={14} />导出 CSV
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2 rounded bg-subtle p-2 text-center text-xs text-ink-2">
        <div><strong className="block text-base text-ink">{items.filter((row) => row.status === 'pending').length}</strong>待核查</div>
        <div><strong className="block text-base text-danger">{items.filter((row) => row.overdue).length}</strong>已逾期</div>
        <div><strong className="block text-base text-ink">{items.filter((row) => row.status !== 'pending').length}</strong>已处理</div>
      </div>
      <StatusSelect filter={filter} onChange={setFilter} />
      {query.isLoading && <p role="status" className="text-sm">正在读取我的巡查…</p>}
      {query.error && <p role="alert" className="text-sm text-danger">{query.error.message}</p>}
      {query.isSuccess && !list.length && <p className="text-sm text-ink-2">当前没有符合条件的巡查点。</p>}
      <div className="max-h-[55vh] space-y-1 overflow-y-auto">
        {list.map((row) => <button type="button" key={row.id} aria-pressed={row.id === selectedId} onClick={() => select(row.id)}
          className={button + ' flex w-full justify-between py-1.5 text-left ' + (row.id === selectedId ? 'bg-subtle ring-1 ring-accent' : '')}>
          <span className="grid min-w-0 gap-1">
            <span className="break-all">{row.title}</span><span className="break-words text-xs text-ink-2">{row.task_name}</span>
            <DispatchLine item={row}/>
          </span>
          <span className="shrink-0 text-xs text-ink-2">{statusNames[row.status]}</span>
        </button>)}
      </div>
    </section>
    {selected && <section className={panel + ' space-y-2'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{selected.task_name}</h2>
        {available.has(selected.task_id) && <button type="button" className={button} onClick={() => openTask(selected)}>在任务地图定位</button>}
      </div>
      <CheckDetails key={selected.id + ':' + selected.revision} item={selected} />
    </section>}
  </div>;
}

export function FieldChecksPage() {
  const [params, setParams] = useSearchParams();
  const userId = useAuthStore((state) => state.user?.id);
  const client = useQueryClient();
  const query = useFieldTasks();
  const available = (query.data ?? []).filter((task) => task.image_count > 0);
  const task = available.find((row) => row.id === params.get('task'));
  const mine = params.get('view') === 'mine';
  const checkId = params.get('check') ?? '';
  const imageId = params.get('image') ?? '';
  const analysisId = params.get('analysis') ?? '';
  const buildingId = params.get('building') ?? '';
  const draftRequested = !!(imageId || analysisId || buildingId);
  const sourceReady = !USE_MOCK && !mine && Boolean(userId && task && imageId && analysisId && buildingId);
  const buildingDraft = useQuery({
    queryKey: ['building-field-draft', userId, task?.id, imageId, analysisId, buildingId],
    enabled: sourceReady,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => {
      if (!task) return null;
      const images = await client.fetchQuery({ queryKey: ['images', task.id], queryFn: () => imagesApi.list(task.id) });
      const source = images.items.find((image) => image.id === imageId);
      if (!source) return null;
      const result = await buildingsApi.saved(source.id);
      if (!result || result.image_id !== source.id || result.analysis_id !== analysisId || result.excluded_ids.includes(buildingId)) return null;
      const candidate = result.features.find((feature) => feature.id === buildingId);
      return candidate ? makeBuildingFieldDraft(source, result, candidate) : null;
    },
  });
  const loadingDraft = sourceReady && (buildingDraft.isPending || buildingDraft.isFetching);
  const initialDraft = sourceReady && !loadingDraft && buildingDraft.isSuccess ? buildingDraft.data ?? undefined : undefined;
  return <main className="survey-workspace mx-auto w-full max-w-[1500px] space-y-4 p-4 md:p-6">
    <header className="survey-header">
      <div className="survey-heading"><div className="flex items-center gap-3">
        <span className="survey-tool-icon"><ClipboardList size={22}/></span><h1>外业巡查</h1>
      </div></div>
      <p className="text-sm text-ink-2">标记耕地、水域和建设用地核查点，分派调查员并跟踪截止日与现场结论。</p>
    </header>
    {!USE_MOCK && <nav aria-label="巡查视图" className="flex flex-wrap gap-2">
      <button className={mine ? button : primary} type="button" aria-pressed={!mine} onClick={() => {
        if (mine) setParams(task ? { task: task.id } : {});
      }}>按任务巡查</button>
      <button className={mine ? primary : button} type="button" aria-pressed={mine}
        onClick={() => { if (!mine) setParams({ view: 'mine' }); }}>分派给我</button>
      <Link className={button} to="/field-dispatch"><CalendarRange size={15}/>巡查调度</Link>
    </nav>}
    {!mine && <section className={panel}>
      <label className="grid max-w-xl gap-1 text-sm">巡查所属任务
        <select className={input} value={task?.id ?? ''} onChange={(event) => setParams(event.target.value ? { task: event.target.value } : {})}>
          <option value="">选择已上传影像的任务</option>
          {available.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>
      {query.error && <p role="alert">{query.error.message}</p>}
    </section>}
    {!mine && !task && <EmptyState
      icon={<ClipboardList className="h-5 w-5" />}
      title="先选择一个任务"
      description="外业巡查按任务组织：选任务后可以在地图上标记耕地、水域、建设用地的核查点，并分派调查员跟踪截止日。也可以切到「分派给我」查看别人分来的巡查。"
    />}
    {!USE_MOCK && !mine && draftRequested && query.isSuccess && <div className={`${panel} flex flex-wrap items-center justify-between gap-2 text-sm`}>
      {loadingDraft ? <p role="status">正在读取建筑核查草稿…</p>
        : sourceReady && buildingDraft.isError ? <p role="alert" className="text-danger">
          建筑核查草稿读取失败。{buildingDraft.error.message}{' '}
          <button type="button" className="underline" onClick={() => void buildingDraft.refetch()}>重试</button>
        </p>
          : initialDraft ? <p>已带入建筑候选的位置和来源。可调整巡查点，并提交外业核查。</p>
            : <p role="status">找不到仍保留的建筑候选。可从建筑提取重新选择，或手工新建巡查点。</p>}
      {task && imageId && <Link className={button} to={{ pathname: '/buildings', search: createSearchParams({ taskId: task.id, imageId }).toString() }}>
        返回建筑提取
      </Link>}
    </div>}
    {USE_MOCK ? <p className={panel}>外业巡查需要连接项目后端。</p> : mine
      ? <AssignedWorkspace available={new Set(available.map((row) => row.id))} selectedId={checkId}
        select={(id) => setParams({ view: 'mine', check: id })} openTask={(row) => setParams({ task: row.task_id, check: row.id })} />
      : task && !loadingDraft && <CheckWorkspace
        key={initialDraft ? `${task.id}:${analysisId}:${buildingId}` : `${task.id}:${checkId}`} task={task} initialCheck={checkId}
        initialDraft={initialDraft}
        onDraftClosed={initialDraft ? (check) => setParams(check ? { task: task.id, check: check.id } : { task: task.id }, { replace: true }) : undefined} />}
  </main>;
}
