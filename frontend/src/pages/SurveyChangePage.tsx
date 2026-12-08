import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChevronDown, Download, Layers, MapPinPlus, Save, ScanLine, SplitSquareHorizontal } from 'lucide-react';
import { GeoJSON } from 'react-leaflet';
import type { FeatureCollection } from 'geojson';
import { Link, useSearchParams } from 'react-router-dom';
import { fieldwork, type ChangePatch, type LandChangeInput, type LandChangeResult } from '../api/fieldwork';
import { USE_MOCK } from '../api/endpoints';
import { monitoring, type MonitoringCaseInput, type MonitoringCaseSummary } from '../api/monitoring';
import type { Surface } from '../api/surveyTools';
import { SurveyMap } from '../components/SurveyMap';
import { ChangeImageryCompare } from '../components/ChangeImageryCompare';
import { LandTransitionMatrix } from '../components/LandTransitionMatrix';
import { canViewTaskPolygons, LAND_COVER_MAP } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import type { Task } from '../types/api';
import { saveFieldFile, useFieldTasks } from './useFieldTasks';
import './surveyWorkspace.css';

// Leaflet 的 SVG 图层只认具体色值，SVG 属性不支持 var()，所以运行时读取 token。
const gisColor = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const panel = 'survey-panel rounded border border-line bg-surface p-4 md:p-5';
const input = 'min-h-9 w-full min-w-0 rounded border border-line-strong bg-transparent px-2 text-sm';
const primary = 'inline-flex min-h-9 items-center justify-center gap-2 rounded bg-accent px-3 text-sm font-medium text-on-accent disabled:opacity-50';
const button = 'inline-flex min-h-8 items-center gap-1.5 rounded border border-line-strong px-2.5 text-sm hover:border-accent';
const fmt = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 1 });
const group = (row: { from_class: number; to_class: number }) => row.from_class + '-' + row.to_class;
const title = (change: ChangePatch) => LAND_COVER_MAP[change.from_class].label + ' → ' + LAND_COVER_MAP[change.to_class].label;
const casePageSize = 6;
const scopeLabel = (revision: number) => revision ? 'r' + revision : '影像范围';

function CoverageBreakdown({ result }: { result: LandChangeResult }) {
  const bands = [
    { label: '发生变化', area: result.changed_area_m2, color: 'var(--gis-warning)' },
    { label: '分类一致', area: result.unchanged_area_m2, color: 'var(--gis-success)' },
    { label: '待补测', area: result.unclassified_area_m2, color: 'var(--gis-ink-muted)' },
    { label: '类别冲突', area: result.ambiguous_area_m2, color: 'var(--gis-danger)' },
  ];
  function share(area: number) {
    return result.common_area_m2 > 0 ? 100 * area / result.common_area_m2 : 0;
  }
  return <figure className="space-y-2" aria-label="共同范围面积构成">
    <div className="flex h-2.5 overflow-hidden rounded-sm bg-inset" aria-hidden="true">
      {bands.map((band) => <div key={band.label} style={{ width: `${share(band.area)}%`, backgroundColor: band.color }}
        title={`${band.label} ${fmt(band.area)} ㎡`} />)}
    </div>
    <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
      {bands.map((band) => <span key={band.label} className="inline-flex items-center gap-1.5 tabular-nums">
        <i className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: band.color }} aria-hidden="true" />
        {band.label} {fmt(share(band.area))}%
      </span>)}
    </figcaption>
  </figure>;
}

function Period({ label, tasks, value, set, version, setVersion, disabled }: {
  label: string; tasks: Task[]; value: string; set: (value: string) => void;
  version: string; setVersion: (value: string) => void; disabled: boolean;
}) {
  const task = tasks.find((row) => row.id === value);
  return <div className="grid min-w-0 grid-cols-[1fr_5.5rem] gap-2">
    <label className="grid gap-1 text-sm">
      {label}任务
      <select className={input} disabled={disabled} value={value} onChange={(event) => set(event.target.value)}>
        <option value="">选择调查任务</option>
        {tasks.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}
      </select>
    </label>
    <label className="grid gap-1 text-sm">
      成果版本
      <input type="number" className={input} min={1} max={task?.current_version}
        placeholder={task ? 'v' + task.current_version : '当前'}
        disabled={!task || disabled} value={version} onChange={(event) => setVersion(event.target.value)} />
    </label>
  </div>;
}

export function SurveyChangePage() {
  const userId = useAuthStore((s) => s.user?.id);
  const [searchParams, setSearchParams] = useSearchParams();
  const openedInitially = useRef(false);
  const analysisSequence = useRef(0);
  const tasksQuery = useFieldTasks();
  const queryClient = useQueryClient();
  const tasks = (tasksQuery.data ?? []).filter((t) => canViewTaskPolygons(t) && t.current_version > 0 && t.image_count > 0);
  const [baseline, setBaseline] = useState('');
  const [comparison, setComparison] = useState('');
  const [baseVersion, setBaseVersion] = useState('');
  const [compVersion, setCompVersion] = useState('');
  const [minArea, setMinArea] = useState('50');
  const [transition, setTransition] = useState('');
  const [active, setActive] = useState<ChangePatch | null>(null);
  const [imagery, setImagery] = useState<'baseline' | 'comparison'>('comparison');
  const [mapMode, setMapMode] = useState<'swipe' | 'single'>('swipe');
  const [showParcels, setShowParcels] = useState(true);
  const [showUnknown, setShowUnknown] = useState(true);
  const [created, setCreated] = useState('');
  const [caseTitle, setCaseTitle] = useState('');
  const [casePage, setCasePage] = useState(1);
  const [showCaseList, setShowCaseList] = useState(true);
  const [run, setRun] = useState<{ input: LandChangeInput; result: LandChangeResult; record?: MonitoringCaseSummary; identity: string }>();
  const listCases = useQuery({
    queryKey: ['monitoring-cases', userId, casePage],
    queryFn: () => monitoring.list(casePage, casePageSize),
    enabled: !USE_MOCK && !!userId,
  });
  const report = useMutation({
    mutationFn: fieldwork.compare,
    onMutate: () => { setRun(undefined); setCaseTitle(''); setTransition(''); selectPatch(null); },
    onSuccess: (result, input) => setRun({ input, result, identity: `analysis:${++analysisSequence.current}` }),
  });
  const openCase = useMutation({
    mutationFn: monitoring.open,
    onSuccess: ({ summary, result }) => {
      report.reset();
      saveCase.reset();
      setCaseTitle('');
      setBaseline(summary.baseline_task_id);
      setComparison(summary.comparison_task_id);
      setBaseVersion(String(summary.baseline_version));
      setCompVersion(String(summary.comparison_version));
      setMinArea(String(summary.min_area_m2));
      setTransition('');
      selectPatch(null);
      setShowCaseList(false);
      setRun({ input: summary, result, record: summary, identity: `snapshot:${summary.id}` });
    },
  });
  const saveCase = useMutation({
    mutationFn: monitoring.save,
    onSuccess: ({ summary, result }) => {
      setRun((previous) => previous && { ...previous, result, record: summary, identity: `snapshot:${summary.id}` });
      setSearchParams({ case: summary.id }, { replace: true });
      setCasePage(1);
      void queryClient.invalidateQueries({ queryKey: ['monitoring-cases', userId] });
    },
  });
  const openSaved = openCase.mutate;
  const initialId = searchParams.get('case') ?? listCases.data?.items[0]?.id;
  useEffect(() => {
    if (openedInitially.current || USE_MOCK || !userId || !initialId) return;
    openedInitially.current = true;
    openSaved(initialId);
  }, [userId, initialId, openSaved]);
  const busy = report.isPending || openCase.isPending || saveCase.isPending;
  const saved = run?.input;
  const result = run?.result;
  const baseTask = tasks.find((task) => task.id === saved?.baseline_task_id);
  const compTask = tasks.find((task) => task.id === saved?.comparison_task_id);
  const basemap = imagery === 'baseline' ? baseTask : compTask;
  const filtered = useMemo(() => (result?.patches ?? []).filter((row) => !transition || group(row) === transition), [result, transition]);
  const layer: FeatureCollection<Surface, { id: number; color: string }> = useMemo(() => ({
    type: 'FeatureCollection',
    features: filtered.map((patch) => ({
      type: 'Feature', geometry: patch.geometry, properties: { id: patch.id, color: LAND_COVER_MAP[patch.to_class].color },
    })),
  }), [filtered]);
  const check = useMutation({
    mutationFn: ({ taskId, patch, details, version }: { taskId: string; patch: ChangePatch; details: string; version: number }) =>
      fieldwork.create(taskId, {
        title: title(patch) + '核查', point: patch.point, category: 'land_change',
        priority: patch.area_m2 >= 1000 ? 'high' : 'normal', detail: details, task_version: version,
      }),
    onSuccess: (_, { taskId, patch }) => {
      setCreated('已加入巡查清单 · ' + title(patch));
      void queryClient.invalidateQueries({ queryKey: ['field-checks', taskId] });
    },
  });
  function selectPatch(patch: ChangePatch | null) {
    setActive(patch);
    setCreated('');
    check.reset();
  }

  function analyze() {
    const params: LandChangeInput = {
      baseline_task_id: baseline, comparison_task_id: comparison,
      baseline_version: baseVersion ? Number(baseVersion) : undefined,
      comparison_version: compVersion ? Number(compVersion) : undefined,
      min_area_m2: Number(minArea),
    };
    openCase.reset();
    saveCase.reset();
    openedInitially.current = true;
    setSearchParams({}, { replace: true });
    report.mutate(params);
  }
  function chooseSaved(id: string) {
    openedInitially.current = true;
    setSearchParams({ case: id }, { replace: true });
    openCase.mutate(id);
  }
  function selectTransition(key: string) {
    setTransition(key);
    selectPatch(key ? result?.patches.find((patch) => group(patch) === key) ?? null : null);
    if (key) setShowParcels(true);
  }
  function saveMonitoringCase() {
    if (!saved || !result || !caseTitle.trim()) return;
    const body: MonitoringCaseInput = {
      title: caseTitle.trim(),
      baseline_task_id: saved.baseline_task_id,
      comparison_task_id: saved.comparison_task_id,
      baseline_version: result.baseline_version,
      comparison_version: result.comparison_version,
      baseline_scope_revision: result.baseline_scope_revision,
      comparison_scope_revision: result.comparison_scope_revision,
      min_area_m2: saved.min_area_m2,
    };
    saveCase.mutate(body);
  }
  function download(kind: 'csv' | 'geojson') {
    if (!result || !compTask || !baseTask) return;
    if (kind === 'csv') {
      const rows = filtered.map((p) => [p.id, LAND_COVER_MAP[p.from_class].label, LAND_COVER_MAP[p.to_class].label,
        p.area_m2.toFixed(2), p.point[0].toFixed(7), p.point[1].toFixed(7), result.baseline_version, result.comparison_version,
        result.baseline_scope_revision, result.comparison_scope_revision, run?.record?.id ?? ''].join(','));
      saveFieldFile('\uFEFF编号,基期类别,对照期类别,面积平方米,经度,纬度,基期版本,对照期版本,基期范围修订,对照期范围修订,监测记录编号\r\n' + rows.join('\r\n'),
        '变化巡查候选.csv', 'text/csv;charset=utf-8');
    } else {
      saveFieldFile(JSON.stringify({
        type: 'FeatureCollection',
        features: filtered.map((p) => ({ type: 'Feature', id: p.id, geometry: p.geometry, properties: {
          from_class: p.from_class, to_class: p.to_class, area_m2: p.area_m2,
          baseline_task_id: baseTask.id, baseline_version: result.baseline_version,
          comparison_task_id: compTask.id, comparison_version: result.comparison_version,
          baseline_scope_revision: result.baseline_scope_revision,
          comparison_scope_revision: result.comparison_scope_revision,
          min_area_m2: saved?.min_area_m2,
          monitoring_case_id: run?.record?.id ?? null,
        } })),
      }), '地表变化图层.geojson', 'application/geo+json');
    }
  }

  const optionsChanged = saved && (saved.baseline_task_id !== baseline || saved.comparison_task_id !== comparison
    || saved.min_area_m2 !== Number(minArea) || saved.baseline_version !== (baseVersion ? Number(baseVersion) : undefined)
    || saved.comparison_version !== (compVersion ? Number(compVersion) : undefined));
  return <main className="survey-workspace mx-auto w-full max-w-[1500px] space-y-4 p-4 md:p-6">
    <header className="survey-header">
      <div className="survey-heading"><div className="flex items-center gap-3">
        <span className="survey-tool-icon"><ScanLine size={22}/></span><h1>地表变化监测</h1>
      </div></div>
      <p className="text-sm text-ink-2">对比同一地段两次调查的图斑，定位农田用途、水域岸线和建设用地的疑似变化。</p>
    </header>
    {USE_MOCK && <p className={panel}>变化监测需要后端空间计算，请连接本地项目。</p>}
    <form className={panel + ' grid gap-3 lg:grid-cols-[1fr_1fr_11rem_auto] lg:items-end'}
      onSubmit={(event) => { event.preventDefault(); analyze(); }}>
      <Period label="基期" tasks={tasks} value={baseline} disabled={busy} set={(id) => { setBaseline(id); setBaseVersion(''); }}
        version={baseVersion} setVersion={setBaseVersion} />
      <Period label="对照期" tasks={tasks} value={comparison} disabled={busy} set={(id) => { setComparison(id); setCompVersion(''); }}
        version={compVersion} setVersion={setCompVersion} />
      <label className="grid gap-1 text-sm">巡查面积下限（㎡）
        <input required type="number" min={1} max={1000000} className={input}
          disabled={busy} value={minArea} onChange={(event) => setMinArea(event.target.value)} />
      </label>
      <button className={primary} disabled={USE_MOCK || !baseline || !comparison || baseline === comparison || busy}>
        {report.isPending ? '正在叠加计算…' : '计算变化'}
      </button>
      {(tasksQuery.isError || report.isError) && <p role="alert" className="text-sm text-danger lg:col-span-4">
        {report.error?.message ?? tasksQuery.error?.message}
      </p>}
      {!tasksQuery.isPending && !tasksQuery.isError && tasks.length < 2 &&
        <p className="text-sm text-ink-2 lg:col-span-4">请先为同一区域建立两个调查任务，并分别保存图斑。</p>}
    </form>
    {!USE_MOCK && <section className={panel + ' space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Archive size={17} aria-hidden />已保存的监测记录
          {!!listCases.data?.total && <span className="text-xs font-normal text-ink-2">共 {listCases.data.total} 条</span>}
        </h2>
        <button type="button" className={button} aria-expanded={showCaseList} aria-controls="monitoring-record-list"
          onClick={() => setShowCaseList((value) => !value)}>
          {showCaseList ? '收起记录' : '浏览记录'}
          <ChevronDown size={14} className={showCaseList ? 'rotate-180' : ''} />
        </button>
      </div>
      <div id="monitoring-record-list" className="space-y-3" hidden={!showCaseList}>
      {listCases.isLoading && <p role="status" className="text-sm text-ink-2">正在读取监测记录…</p>}
      {listCases.error && <p role="alert" className="text-sm text-danger">{listCases.error.message}</p>}
      {openCase.error && <p role="alert" className="text-sm text-danger">{openCase.error.message}</p>}
      {listCases.data?.total === 0 && <p className="text-sm text-ink-2">完成一次变化计算后，可为结果命名并保存。</p>}
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {listCases.data?.items.map((row) => <li key={row.id}>
          <button type="button" disabled={busy} onClick={() => chooseSaved(row.id)}
            aria-pressed={run?.record?.id === row.id}
            className="w-full space-y-1 rounded border border-line px-3 py-2 text-left hover:border-accent aria-pressed:border-accent disabled:opacity-60">
            <span className="block break-words text-sm font-semibold">{row.title}</span>
            <span className="block break-words text-xs text-ink-2">{row.baseline_task_name} v{row.baseline_version} → {row.comparison_task_name} v{row.comparison_version}</span>
            <span className="block text-xs text-ink-2">
              变化 {fmt(row.changed_area_m2)} ㎡ · {new Date(row.created_at).toLocaleDateString('zh-CN')}
            </span>
          </button>
        </li>)}
      </ul>
      {(casePage > 1 || (listCases.data?.total ?? 0) > casePageSize) && <div className="flex items-center gap-2 text-xs text-ink-2">
        <button className={button + ' disabled:opacity-40'} type="button" disabled={casePage === 1 || listCases.isFetching}
          onClick={() => setCasePage((page) => page - 1)}>上一页</button>
        <span>第 {casePage} 页</span>
        <button className={button + ' disabled:opacity-40'} type="button"
          disabled={listCases.isFetching || casePage >= Math.ceil((listCases.data?.total ?? 0) / casePageSize)}
          onClick={() => setCasePage((page) => page + 1)}>下一页</button>
      </div>}
      </div>
    </section>}
    {result && !optionsChanged && baseTask && compTask && basemap && <div className="space-y-4">
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{baseTask.name} v{result.baseline_version} → {compTask.name} v{result.comparison_version}</h2>
          <span className="text-xs text-ink-2">调查范围修订 {scopeLabel(result.baseline_scope_revision)} / {scopeLabel(result.comparison_scope_revision)}</span>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            ['共同覆盖', result.common_area_m2], ['类别变化', result.changed_area_m2],
            ['类别一致', result.unchanged_area_m2], ['待补测', result.unclassified_area_m2],
            ['类别冲突', result.ambiguous_area_m2],
          ].map(([label, area]) => <div key={label} className="border-l border-line pl-3">
            <dt className="text-xs text-ink-2">{label}</dt><dd className="mt-1 text-lg font-semibold">{fmt(Number(area))} <small className="text-xs">㎡</small></dd>
          </div>)}
        </dl>
        <div className="mt-3"><CoverageBreakdown result={result} /></div>
        {(result.change_confidence !== undefined || (result.warnings?.length ?? 0) > 0) && (
          <div className="mt-3 space-y-2">
            {result.change_confidence !== undefined && (
              <p className="text-sm text-ink-2">
                结论置信度 <strong>{Math.round(result.change_confidence * 100)}%</strong>
                {result.radiometry?.gain_ratio != null && (
                  <span className="ml-2 text-xs text-ink-3">
                    · 两期亮度增益比 {result.radiometry.gain_ratio.toFixed(2)}
                    {!result.radiometry.comparable && (
                      <span className="ml-1 text-warning">（不可比，已按 {Math.round(result.radiometry.discount * 100)}% 打折）</span>
                    )}
                  </span>
                )}
              </p>
            )}
            {(result.warnings ?? []).map((warning) => (
              <p key={warning} role="alert" className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning">
                {warning}
              </p>
            ))}
          </div>
        )}
        {run?.record ? <p role="status" className="mt-3 break-words text-sm text-ink-2">监测记录 · {run.record.title}</p>
          : <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault();
            saveMonitoringCase();
          }}>
            <label className="grid min-w-40 gap-1 text-sm">监测记录名称
              <input className={input} value={caseTitle} required maxLength={100} disabled={busy}
                onChange={(event) => setCaseTitle(event.target.value)} placeholder="例如 南区耕地十二月复查" />
            </label>
            <button className={primary} disabled={!caseTitle.trim() || busy}>
              <Save size={15} />{saveCase.isPending ? '正在保存…' : '保存计算结果'}
            </button>
            {saveCase.error && <p role="alert" className="w-full text-sm text-danger">{saveCase.error.message}</p>}
          </form>}
      </section>
      <div className="grid items-start gap-4 xl:grid-cols-[1.25fr_1fr]">
        <section className={panel + ' min-w-0 space-y-3'}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">变化地图</h2>
            <div className="flex gap-1.5" role="group" aria-label="影像比对方式">
              <button className={button + ' aria-pressed:border-accent aria-pressed:bg-subtle'}
                type="button" aria-pressed={mapMode === 'swipe'} onClick={() => setMapMode('swipe')}>
                <SplitSquareHorizontal size={15} />卷帘比对
              </button>
              <button className={button + ' aria-pressed:border-accent aria-pressed:bg-subtle'}
                type="button" aria-pressed={mapMode === 'single'} onClick={() => setMapMode('single')}>
                <Layers size={15} />单期影像
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            {mapMode === 'single' && <label>底图 <select className={button} value={imagery} onChange={(e) => setImagery(e.target.value as typeof imagery)}>
              <option value="baseline">基期影像</option><option value="comparison">对照期影像</option>
            </select></label>}
            <label><input type="checkbox" checked={showParcels} onChange={(e) => setShowParcels(e.target.checked)} /> 变化图斑</label>
            <label><input type="checkbox" checked={showUnknown} onChange={(e) => setShowUnknown(e.target.checked)} /> 待核实区域</label>
          </div>
          {(() => {
            // React Leaflet does not replace an existing GeoJSON layer's data prop.
            const layers = <Fragment key={run.identity}>
            <GeoJSON data={result.scope} style={{ color: gisColor('--gis-ink-muted'), dashArray: '6 5', fill: false, weight: 2 }} />
            {showUnknown && result.unclassified && <GeoJSON data={result.unclassified} interactive={false} style={{ color: gisColor('--gis-ink-muted'), fillOpacity: .17, weight: 1 }} />}
            {showUnknown && result.ambiguous && <GeoJSON data={result.ambiguous} interactive={false} style={{ color: gisColor('--gis-danger'), fillOpacity: .30, weight: 2 }} />}
            {showParcels && <GeoJSON key={`transition:${transition}`} data={layer}
              style={(f) => ({ color: f?.properties.color, fillOpacity: .42, weight: 2 })}
              onEachFeature={(f, item) => item.on('click', () => selectPatch(filtered.find((p) => p.id === f.properties.id) ?? null))} />}
            {showParcels && active && <GeoJSON key={active.id} data={active.geometry} interactive={false}
              style={{ color: gisColor('--gis-on-accent'), fill: false, weight: 3, dashArray: '5 3' }} />}
            </Fragment>;
            return mapMode === 'swipe'
              ? <ChangeImageryCompare key={baseTask.id + compTask.id} baseline={baseTask} comparison={compTask}
                scope={result.scope} focus={active?.geometry}>{layers}</ChangeImageryCompare>
              : <SurveyMap key={basemap.id} task={basemap} focus={active?.geometry ?? result.scope}>{layers}</SurveyMap>;
          })()}
          <p className="text-xs text-ink-2">色块按对照期类别着色。灰色是待补测，红色是同一期里有多个类别重叠的范围。</p>
        </section>
        <div className="min-w-0 space-y-4">
        <section className={panel + ' min-w-0'}>
          <LandTransitionMatrix result={result} selected={transition} onSelect={selectTransition} />
        </section>
        <section className={panel + ' space-y-3'}>
          <h2 className="font-semibold">变化去向与巡查候选</h2>
          <label className="grid gap-1 text-sm">按变化类型筛选
            <select className={input} value={transition} onChange={(event) => selectTransition(event.target.value)}>
              <option value="">所有变化类型</option>
              {result.transitions.map((row) => <option key={group(row)} value={group(row)}>
                {LAND_COVER_MAP[row.from_class].label} → {LAND_COVER_MAP[row.to_class].label} · {fmt(row.area_m2)} ㎡
              </option>)}
            </select>
          </label>
          <p className="text-xs text-ink-2">达到面积下限的候选共 {result.patch_count} 处，按面积显示前 {result.patches.length} 处。</p>
          <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
            {filtered.map((patch) => <button key={patch.id} type="button" aria-pressed={patch.id === active?.id}
              onClick={() => selectPatch(patch)}
              className={'flex w-full justify-between gap-2 rounded border px-2 py-1.5 text-left text-sm ' +
                (patch.id === active?.id ? 'border-accent bg-subtle' : 'border-line')}>
              <span>#{patch.id} {title(patch)}</span><span className="shrink-0">{fmt(patch.area_m2)} ㎡</span>
            </button>)}
            {!filtered.length && <p className="text-sm text-ink-2">当前筛选下没有巡查候选。</p>}
          </div>
          {active && <div className="space-y-2 rounded border border-line p-2">
            <p className="font-mono text-xs">{active.point[0].toFixed(6)}, {active.point[1].toFixed(6)}</p>
            <button className={button} type="button" disabled={check.isPending || !!created} onClick={() => check.mutate({
              taskId: compTask.id, patch: active, version: result.comparison_version,
              details: `基期 ${baseTask.name} v${result.baseline_version}，对照期 v${result.comparison_version}。疑似变化面积 ${fmt(active.area_m2)} ㎡。`
                + (run?.record ? `来自监测记录「${run.record.title}」。` : ''),
            })}><MapPinPlus size={15} />加入外业巡查</button>
            {created && <p role="status" className="text-sm">{created}{' '}
              <Link className="underline" to={`/field-checks?task=${compTask.id}`}>查看</Link></p>}
            {check.error && <p role="alert" className="text-sm text-danger">{check.error.message}</p>}
          </div>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!filtered.length} onClick={() => download('csv')}>
              <Download size={15} />候选 CSV</button>
            <button type="button" className={button} disabled={!filtered.length} onClick={() => download('geojson')}>
              <Download size={15} />变化图层</button>
          </div>
        </section>
        </div>
      </div>
    </div>}
  </main>;
}
