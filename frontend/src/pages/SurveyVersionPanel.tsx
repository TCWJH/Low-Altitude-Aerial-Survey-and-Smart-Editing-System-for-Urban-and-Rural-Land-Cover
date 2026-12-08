import { useMemo, useState } from 'react';
import { GeoJSON } from 'react-leaflet';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { versionsApi } from '../api/endpoints';
import { surveyTools } from '../api/surveyTools';
import { canEditTaskPolygons, CHANGE_TYPE_LABELS, LAND_COVER_MAP } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import { compareParcels, type ParcelChange } from '../utils/surveyVersions';
import { SurveyMap } from '../components/SurveyMap';
import { mainButton, panel, toolButton, VersionSelect } from '../components/SurveyControls';
import type { Task } from '../types/api';

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function SurveyVersionPanel({ task }: { task: Task }) {
  const user = useAuthStore((s) => s.user);
  const client = useQueryClient();
  const [from, setFrom] = useState(Math.max(1, task.current_version - 1));
  const [to, setTo] = useState(task.current_version);
  const [confirm, setConfirm] = useState<{ base: number; target: number } | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, select] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('全部');
  const history = useQuery({ queryKey: ['versions',task.id], queryFn: () => versionsApi.list(task.id) });
  const before = useQuery({ queryKey: ['snapshot',task.id,from], queryFn: () => surveyTools.snapshot(task.id,from) });
  const after = useQuery({ queryKey: ['snapshot',task.id,to], queryFn: () => surveyTools.snapshot(task.id,to) });
  const changes = useMemo(() => before.data && after.data ? compareParcels(before.data.features,after.data.features) : [],[before.data,after.data]);
  const filtered = changes.filter((item) => filter === '全部' || item.kind === filter);
  const focused = changes.find((c) => c.id === selected);
  const slice = filtered.slice(page * 20, page * 20 + 20);
  const restore = useMutation({
    mutationFn: (intent: {base: number; target: number; reason: string}) => surveyTools.restore(task.id,intent.target,intent.base,intent.reason),
    onSuccess: ({version}, intent) => {
      for (const key of ['task','tasks','versions','stats','polygons','task-versions','task-stats','task-polygons','survey-quality']) {
        void client.invalidateQueries({queryKey: key === 'tasks' ? [key] : [key,task.id]});
      }
      setFrom(intent.base); setTo(version); setConfirm(null); select(null); setPage(0); setReason('');
      setNotice('已将 v' + intent.target + ' 恢复为新版本 v' + version + '，可在时间线查看操作记录。');
    },
    onError: () => { void client.invalidateQueries({queryKey:['task',task.id]}); },
  });
  const resetSelection = () => { select(null); setPage(0); setConfirm(null); setNotice(''); restore.reset(); };
  const summaries = ['全部','新增','移除','修改'];
  const error = before.error ?? after.error;
  const classLabel = (c: ParcelChange) => [c.before && LAND_COVER_MAP[c.before.properties.class_id].label,
    c.after && LAND_COVER_MAP[c.after.properties.class_id].label].filter(Boolean).join(' → ');
  return <>
    <section className={panel}>
      <div className="flex flex-wrap items-center gap-4">
        <VersionSelect label="基准" current={task.current_version} value={from} onChange={(v) => {resetSelection();setFrom(v);}}/>
        <VersionSelect label="对照" current={task.current_version} value={to} onChange={(v) => {resetSelection();setTo(v);}}/>
        <span className="text-sm text-ink-2">从基准到对照，按图斑编号逐一比对。</span>
      </div>
      {before.data && after.data && <div className="flex flex-wrap gap-2">{summaries.map((f) =>
        <button key={f} className={filter === f ? mainButton : toolButton} aria-pressed={filter===f}
          onClick={() => {setFilter(f);setPage(0);select(null);}}>{f} {f === '全部' ? changes.length : changes.filter((c) => c.kind === f).length}</button>)}</div>}
      {error && <p role="alert">{error.message}</p>}
    </section>
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className={panel}><h2 className="font-semibold">变更位置</h2>
        <SurveyMap task={task} focus={focused?.after?.geometry ?? focused?.before?.geometry}>
          {filtered.map((c) => <ChangeLayers key={[from,to,c.id].join('-')} change={c} selected={selected === c.id} onSelect={() => select(c.id)}/>)}
        </SurveyMap>
        <div className="flex flex-wrap gap-4 text-sm"><span className="text-danger">虚线 · 基准边界</span><span className="text-success">实线 · 对照边界</span></div>
      </section>
      <section className={panel}><h2 className="font-semibold">图斑变更清单</h2>
        <p className="text-xs text-ink-2">点击图斑可定位。修改包括类别、边界或来源属性的变化。</p>
        {before.isPending || after.isPending ? <p>正在读取快照…</p> : !error && filtered.length === 0 ?
          <p className="text-sm">{from === to ? '两个选择指向同一版本。' : '所选条件下没有图斑差异。'}</p> : null}
        <div className="max-h-72 overflow-auto">{slice.map((c) => <button key={c.id} onClick={() => select(c.id)}
          className={'block w-full border-b border-line px-2 py-2 text-left text-sm hover:bg-raised ' + (c.id === selected ? 'bg-accent-soft' : '')}>
          <strong>{c.kind}</strong> · {classLabel(c)} {c.labels.join('、')}
          <span className="block font-mono text-xs text-ink-3">{c.id}</span></button>)}</div>
        {filtered.length > 20 && <div className="flex items-center gap-2 text-xs"><button className={toolButton} disabled={page === 0} onClick={() => setPage(page-1)}>上一页</button>
          {page+1} / {Math.ceil(filtered.length/20)}<button className={toolButton} disabled={(page+1)*20 >= filtered.length} onClick={() => setPage(page+1)}>下一页</button></div>}
      </section>
    </div>
    {canEditTaskPolygons(task,user) && from < task.current_version && <section className={panel}>
      <h2 className="font-semibold">恢复基准版本</h2>
      {confirm ? <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) restore.mutate({...confirm,reason:reason.trim()}); }}>
        <p className="text-sm">将 v{confirm.target} 的全部图斑复制成 v{confirm.base + 1}，已有版本均可继续查阅。</p>
        <label className="block text-sm">恢复原因<input className="ml-2 w-64 max-w-full rounded border p-2" value={reason} maxLength={200} required onChange={(e) => setReason(e.target.value)}/></label>
        <div className="flex gap-2"><button className={mainButton} disabled={!reason.trim() || restore.isPending || confirm.base !== task.current_version}>确认恢复</button>
        <button type="button" className={toolButton} disabled={restore.isPending} onClick={() => {setConfirm(null); restore.reset();}}>取消</button></div>
        {confirm.base !== task.current_version && <p role="alert">工作版本已变化，请取消并重新核对。</p>}
        {restore.error && <p role="alert">{restore.error.message}</p>}
      </form> : <button className={toolButton} onClick={() => {setConfirm({base:task.current_version,target:from});setReason('');}}>恢复到 v{from}…</button>}
    </section>}
    {notice && <p role="status" className={panel}>{notice}</p>}
    <section className={panel}><h2 className="font-semibold">版本与审核记录</h2>
      {history.error && <p role="alert">{history.error.message}</p>}
      <ol className="max-h-72 overflow-auto divide-y divide-line">{history.data?.items.map((entry,i) =>
        <li key={i} className="flex flex-wrap gap-x-3 gap-y-1 py-2 text-sm"><strong>v{entry.version}</strong>
          <span>{CHANGE_TYPE_LABELS[entry.change_type]}</span><span>{entry.change_log}</span>
          <span className="text-ink-3">{entry.changed_by?.username ?? '系统'} · {new Date(entry.changed_at).toLocaleString()}</span></li>)}</ol>
    </section>
  </>;
}

function ChangeLayers({change,selected,onSelect}: {change: ParcelChange; selected: boolean; onSelect: () => void}) {
  const events = {click:onSelect};
  return <>
    {change.after && <GeoJSON data={change.after.geometry} style={{color:token('--gis-success'),fillOpacity:selected?0.42:0.2,weight:selected?4:2}} eventHandlers={events}/>}
    {change.before && <GeoJSON data={change.before.geometry} style={{color:token('--gis-danger'),fillOpacity:change.after?0:0.15,weight:selected?4:2,dashArray:'6 5'}} eventHandlers={events}/>}
  </>;
}
