import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GeoJSON, Polygon, Polyline, CircleMarker, Pane } from 'react-leaflet';
import { imagesApi } from '../api/endpoints';
import { surveyTools } from '../api/surveyTools';
import { canViewTaskPolygons, isTaskParticipant, LAND_COVER_MAP } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import { SurveyMap } from '../components/SurveyMap';
import { area, mainButton, panel, toolButton, VersionSelect } from '../components/SurveyControls';
import type { ClassId, Task } from '../types/api';

type Point = [number, number];
interface Draft { base: number; points: Point[] }
const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const issues = [
  { key: 'gaps', label: '范围内漏绘', colorToken: '--gis-warning', metric: 'gap_m2' },
  { key: 'overlaps', label: '范围内重叠', colorToken: '--gis-danger', metric: 'overlap_m2' },
  { key: 'outside', label: '超出范围', colorToken: '--gis-accent-ink', metric: 'outside_m2' },
] as const;

export function SurveyQualityPanel({ task }: { task: Task }) {
  const user = useAuthStore((s) => s.user);
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [visible, setVisible] = useState<string[]>(issues.map((issue) => issue.key));
  const [inspect, setInspect] = useState(false);
  const [showParcels, setShowParcels] = useState(true);
  const version = selected ?? task.current_version;
  const boundaryKey = ['survey-area', task.id, user?.id];
  const boundary = useQuery({ queryKey: boundaryKey, queryFn: () => surveyTools.boundary(task.id) });
  const images = useQuery({ queryKey: ['images', task.id], queryFn: () => imagesApi.list(task.id) });
  const saved = boundary.data;
  const revision = saved?.revision ?? 0;
  const canEdit = user?.role === 'surveyor' && isTaskParticipant(task, user) && task.status !== 'done' && task.status !== 'inferring' && task.image_count > 0;
  const hasResults = canViewTaskPolygons(task) && version > 0;
  const parcels = useQuery({
    queryKey: ['snapshot', task.id, version],
    queryFn: () => surveyTools.snapshot(task.id, version),
    enabled: hasResults && showParcels,
  });
  const quality = useQuery({
    queryKey: ['survey-quality', task.id, user?.id, version, revision],
    queryFn: () => surveyTools.quality(task.id, version, revision),
    enabled: inspect && hasResults && revision > 0,
  });
  const result = inspect ? quality.data : undefined;
  const save = useMutation({
    mutationFn: (value: Draft) => surveyTools.saveBoundary(task.id, value.base, { type: 'Polygon', coordinates: [[...value.points, value.points[0]]] }),
    onSuccess: (next) => { client.setQueryData(boundaryKey, next); setDraft(null); setInspect(hasResults); },
    onError: () => { void boundary.refetch(); },
  });
  const begin = (points: Point[] = []) => { save.reset(); setDraft({ base: revision, points }); };
  const latLngs = draft?.points.map(([x,y]): Point => [y,x]) ?? [];
  const staleDraft = !!draft && draft.base !== revision;
  return <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">范围与问题位置</h2>
        <span className="text-xs text-ink-2">蓝线为已保存边界，虚线为影像边界</span></div>
      <SurveyMap task={task} onPoint={draft && !save.isPending ? (point) => setDraft((d) => d && ({ ...d, points: [...d.points, point] })) : undefined}>
        {showParcels && parcels.data && <GeoJSON key={'parcels-' + version} data={parcels.data} interactive={false} style={(feature) => {
          const cls = LAND_COVER_MAP[feature?.properties.class_id as ClassId];
          return { color: cls?.borderColor ?? cssVar('--gis-border-strong'), fillColor: cls?.color ?? cssVar('--gis-border'), weight: 1.5, fillOpacity: 0.28 };
        }}/>}
        <Pane name="survey-boundary" style={{zIndex:430, pointerEvents:'none'}}>
          {saved?.geometry && <GeoJSON key={'scope-' + revision} data={saved.geometry} interactive={false} style={{ color: cssVar('--gis-accent'), weight: 2.5, fill: false }}/>}</Pane>
        {result && !draft && issues.map(({key,colorToken}) => result[key] && visible.includes(key) &&
          <GeoJSON key={[key, result.version, revision].join('-')} data={result[key]!} interactive={false} style={{color: cssVar(colorToken), weight: 1.5, fillOpacity: 0.42}}/>)}
        {latLngs.length >= 3 ? <Polygon positions={latLngs} interactive={false} pathOptions={{color: cssVar('--gis-success'),dashArray:'5 4',fillOpacity:0.16}}/>
          : latLngs.length > 0 && <Polyline positions={latLngs} interactive={false} pathOptions={{color: cssVar('--gis-success')}}/>}
        {latLngs.map((p,i) => <CircleMarker key={i} center={p} radius={3} interactive={false} pathOptions={{color: cssVar('--gis-success'),fillOpacity:1}}/>)}
      </SurveyMap>
      {hasResults && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="survey-legend-item"><input type="checkbox" checked={showParcels} onChange={(e) => setShowParcels(e.target.checked)}/>分类图斑</label>
        {result && !draft && issues.map(({key,label,colorToken}) =>
          <label key={key} className="survey-legend-item"><input type="checkbox" checked={visible.includes(key)} onChange={() => setVisible((v) => v.includes(key) ? v.filter((k) => k !== key) : [...v,key])}/>
            <i aria-hidden="true" style={{background:cssVar(colorToken)}}/>{label}</label>)}
      </div>}
      {showParcels && parcels.error && <p role="alert" className="text-xs text-danger">{parcels.error.message}</p>}
    </section>
    <aside className="space-y-4">
      <section className={panel}><h2 className="font-semibold">调查边界</h2>
        {boundary.isError ? <p role="alert">{boundary.error.message}</p> : !saved ? <p>正在读取边界…</p> :
          <p className="text-sm text-ink-2">{revision ? '范围 R' + revision + ' · ' + area(saved.area_m2 ?? 0) : '尚未划定范围。可沿调查区落点，也可选用单景影像边界。'}</p>}
        {canEdit && saved && !draft && <div className="flex flex-wrap gap-2">
          <button className={mainButton} onClick={() => begin()}>绘制调查边界</button>
          {images.data?.items.length ? <select aria-label="采用影像边界" className={toolButton + ' max-w-full'} value="" onChange={(e) => {
            const image = images.data?.items.find((i) => i.id === e.target.value);
            if (image) { const [w,s,east,n] = image.bbox; begin([[w,s],[east,s],[east,n],[w,n]]); }
          }}><option value="">采用影像边界…</option>{images.data.items.map((i) => <option key={i.id} value={i.id}>{i.filename}</option>)}</select> : null}
        </div>}
        {draft && <><p className="text-sm">已选 {draft.points.length} 个点。沿边界依次单击，保存时自动闭合。</p>
          <div className="flex flex-wrap gap-2"><button className={toolButton} disabled={!draft.points.length || save.isPending} onClick={() => setDraft({...draft,points:draft.points.slice(0,-1)})}>撤销一点</button>
          <button className={toolButton} disabled={save.isPending} onClick={() => {setDraft(null); save.reset();}}>取消</button>
          <button className={mainButton} disabled={staleDraft || draft.points.length < 3 || save.isPending} onClick={() => save.mutate(draft)}>{save.isPending ? '保存中…' : '保存范围'}</button></div>
          {staleDraft && <p role="alert">已有其他人保存了新边界。取消本次绘制后可按最新范围重新开始。</p>}
          {save.error && <p role="alert" className="text-sm text-danger">{save.error.message}</p>}</>}
      </section>
      <section className={panel}><h2 className="font-semibold">图斑覆盖质检</h2>
        <p className="text-sm text-ink-2">覆盖率按范围内全部图斑的合并面积计算，重叠部分只计一次。</p>
        {hasResults && <VersionSelect label="图斑版本" current={task.current_version} value={version} onChange={setSelected}/>}
        <div><button className={mainButton} disabled={!hasResults || !revision || !!draft || quality.isFetching}
          onClick={() => { if (inspect) void quality.refetch(); else setInspect(true); }}>{quality.isFetching ? '检查中…' : '运行质检'}</button></div>
        {(!revision || !hasResults) && <p className="text-xs text-ink-3">{!revision ? '请先保存调查边界。' : '请先开始人工绘图或完成模型分析。'}</p>}
        {quality.error && <p role="alert" className="text-sm text-danger">{quality.error.message}</p>}
        {result && <div aria-live="polite" className="space-y-2 border-t border-line pt-3">
          <div className="text-xs text-ink-3">图斑 v{result.version} · 范围 R{result.revision}</div>
          <div className="text-xl font-semibold">{Math.min(100,100 * result.covered_m2 / result.scope_m2).toFixed(2)}% <span className="text-sm font-normal">已覆盖</span></div>
          <div className="survey-coverage" aria-hidden="true"><span style={{width: Math.min(100,100 * result.covered_m2 / result.scope_m2) + '%'}}/></div>
          <dl className="space-y-2 text-sm">{[['范围内已绘',result.covered_m2] as const, ...issues.map((i) => [i.label, result[i.metric]] as const)].map(([k,v]) =>
            <div key={k} className="flex justify-between gap-2"><dt>{k}</dt><dd className="font-mono">{area(v)}</dd></div>)}</dl>
        </div>}
      </section>
    </aside>
  </div>;
}
