import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronLeft, ChevronRight, Download, ExternalLink, MapPinPlus, Save, ScanLine } from 'lucide-react';
import type { FeatureCollection } from 'geojson';
import type { PathOptions } from 'leaflet';
import { GeoJSON } from 'react-leaflet';
import { createSearchParams, Link, useSearchParams } from 'react-router-dom';
import { buildingsApi, type BuildingFeature, type BuildingOptions, type BuildingProperties, type BuildingResult } from '../api/buildings';
import { imagesApi, USE_MOCK } from '../api/endpoints';
import type { Surface } from '../api/surveyTools';
import { SurveyMap } from '../components/SurveyMap';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { ApiError } from '../types/api';
import { formatImageResolution } from '../utils/geo';
import { csvCell, saveFieldFile, useFieldTasks } from './useFieldTasks';
import './surveyWorkspace.css';
import './buildingExtraction.css';

// Leaflet 的 SVG 图层只认具体色值，SVG 属性不支持 var()，所以运行时读取 token。
const gisColor = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const pageSize = 8;
const defaults = { threshold: '0.5', minArea: '8' };
const emptyIds: string[] = [];

const copy = {
  zh: {
    title: '建筑提取', intro: '从单景正射航片提取建筑候选轮廓，叠加原图核验后导出。',
    inputs: '影像与参数', task: '调查任务', chooseTask: '选择任务', image: '源航片', chooseImage: '选择航片',
    threshold: '提取阈值', areaFilter: '最小面积（㎡）', thresholdHint: '阈值越高，候选轮廓通常越少。',
    areaHint: '低于此面积的轮廓将被过滤。', run: '提取建筑', rerun: '重新提取建筑', running: '正在读取影像并提取建筑轮廓，耗时随影像尺寸变化。',
    replaceResult: '重新提取会更新本景已保存的成果，请重新核验轮廓。',
    mock: '建筑提取需要连接本地推理服务，请使用已部署的版本。', noTasks: '暂无可见的调查任务。',
    noImages: '该任务暂无航片。', viewTask: '打开任务影像页', retry: '重新读取', tasksError: '任务列表读取失败',
    imageError: '影像列表读取失败', modelError: '模型状态读取失败', invalid: '请填写有效的阈值和最小面积。',
    tooLarge: '本景影像超过模型的像素上限，请选择较小的 GeoTIFF。',
    model: '提取模型', modelLoading: '正在读取模型状态…', available: '可用', unavailable: '权重或推理服务未就绪',
    training: '训练数据', nominal: '参考地面分辨率', pixelLimit: '单景像素上限', reference: '查看研究来源',
    map: '轮廓核验', imagery: '选择航片后在此显示原图。', overlays: '建筑轮廓', opacity: '填充透明度',
    retained: '保留轮廓', totalArea: '保留轮廓面积', candidates: '候选轮廓', excluded: '已排除',
    list: '候选核验清单', listHint: '选择编号可定位。排除项留在清单，导出文件只含保留项。',
    emptyResult: '没有达到当前阈值和面积要求的候选轮廓。', noResult: '提取完成后可逐栋核验和导出。',
    id: '编号', area: '面积（㎡）', score: '模型分数', action: '核验操作', exclude: '排除', restore: '恢复',
    restoreAll: '恢复全部', previous: '上一页', next: '下一页', geojson: '导出 GeoJSON', csv: '导出 CSV',
    errorRun: '提取失败', auditNote: '模型分数用于候选排序，不代表测绘精度。请依据原图逐栋核验。',
    completed: '提取完成', seconds: '秒', selectFirst: '选择航片并运行提取以获得建筑轮廓。',
    exportNote: 'GeoJSON 使用 WGS84（EPSG:4326）。',
    savedLoading: '正在查找已保存的提取成果…', savedError: '已保存成果读取失败',
    saveReview: '保存核验', saving: '正在保存核验…', savedReview: '核验已保存，建筑统计已更新。',
    pendingReview: '还有未保存的核验修改。', reviewError: '核验保存失败', reviewConflict: '这份成果已在别处更新。重新读取会丢弃本页未保存的修改。',
    reloadReview: '重新读取已保存成果', stats: '查看本任务建筑统计',
    fieldCheck: '创建建筑巡查点', fieldSaveFirst: '保存该轮廓的核验结果后，即可创建巡查点。',
  },
  en: {
    title: 'Building extraction', intro: 'Extract building candidates from one orthophoto, check them on the source image, and export the retained footprints.',
    inputs: 'Imagery and settings', task: 'Survey task', chooseTask: 'Choose a task', image: 'Source image', chooseImage: 'Choose an image',
    threshold: 'Extraction threshold', areaFilter: 'Minimum area (m²)', thresholdHint: 'A higher threshold usually keeps fewer candidates.',
    areaHint: 'Footprints smaller than this area are filtered out.', run: 'Extract buildings', rerun: 'Extract again', running: 'Reading imagery and extracting footprints. Duration depends on image size.',
    replaceResult: 'Extracting again replaces this image’s saved result and starts a new review.',
    mock: 'Building extraction requires a connected inference service. Open the deployed application.', noTasks: 'No survey tasks are available.',
    noImages: 'This task has no imagery yet.', viewTask: 'Open task imagery', retry: 'Retry', tasksError: 'Could not load survey tasks',
    imageError: 'Could not load task imagery', modelError: 'Could not load model status', invalid: 'Enter a valid threshold and minimum area.',
    tooLarge: 'This image exceeds the model’s pixel limit. Choose a smaller GeoTIFF.',
    model: 'Extraction model', modelLoading: 'Checking the model…', available: 'Available', unavailable: 'Model weights or inference service unavailable',
    training: 'Training data', nominal: 'Reference ground resolution', pixelLimit: 'Maximum image pixels', reference: 'View research reference',
    map: 'Footprint review', imagery: 'Choose an image to view it here.', overlays: 'Building outlines', opacity: 'Fill opacity',
    retained: 'Retained footprints', totalArea: 'Retained footprint area', candidates: 'Candidates', excluded: 'Excluded',
    list: 'Candidate review list', listHint: 'Select an ID to locate it. Excluded rows stay here, and exports include retained rows.',
    emptyResult: 'No footprints meet the current threshold and minimum area.', noResult: 'Extract footprints to review and export them.',
    id: 'ID', area: 'Area (m²)', score: 'Model score', action: 'Review action', exclude: 'Exclude', restore: 'Restore',
    restoreAll: 'Restore all', previous: 'Previous page', next: 'Next page', geojson: 'Export GeoJSON', csv: 'Export CSV',
    errorRun: 'Extraction failed', auditNote: 'Scores rank candidates. Check each footprint against the source imagery before use.',
    completed: 'Extraction complete', seconds: 's', selectFirst: 'Choose an image and run extraction to show building footprints.',
    exportNote: 'GeoJSON uses WGS84 (EPSG:4326).',
    savedLoading: 'Checking for saved results…', savedError: 'Could not load saved results',
    saveReview: 'Save review', saving: 'Saving review…', savedReview: 'Review saved. Building statistics updated.',
    pendingReview: 'Review changes are unsaved.', reviewError: 'Could not save review', reviewConflict: 'This result was updated elsewhere. Reloading discards unsaved changes on this page.',
    reloadReview: 'Reload saved results', stats: 'View task building statistics',
    fieldCheck: 'Create building field check', fieldSaveFirst: 'Save the footprint review to create a field check.',
  },
};

const panel = 'survey-panel min-w-0 rounded border p-4 md:p-5';
const control = 'building-control min-h-10 w-full min-w-0 rounded border px-2.5 text-sm';
const action = 'building-control inline-flex min-h-8 items-center justify-center gap-1.5 rounded border px-2.5 text-xs font-medium enabled:hover:border-[var(--gis-accent)] disabled:opacity-50';

function referenceUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url.href;
  } catch {
    return undefined;
  }
}

function exportGeoJson(result: BuildingResult, features: BuildingFeature[], area: number) {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: features.map((feature) => ({ ...feature, properties: { ...feature.properties, class_id: 2 } })),
    metadata: {
      image_id: result.image_id, model: result.model, threshold: result.threshold, min_area_m2: result.min_area_m2,
      analysis_id: result.analysis_id, review_revision: result.review_revision,
      candidate_count: result.candidate_count, retained_count: features.length,
      excluded_count: result.features.length - features.length, total_area_m2: area,
    },
  }, null, 2);
}

export function BuildingExtractionPage() {
  const { lang } = useI18n();
  const text = copy[lang];
  const userId = useAuthStore((state) => state.user?.id);
  const tasks = useFieldTasks();
  const queryClient = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const taskId = search.get('taskId') ?? '';
  const imageId = search.get('imageId') ?? '';
  const [draft, setDraft] = useState<{ imageId: string; threshold?: string; minArea?: string }>();
  const [review, setReview] = useState<{ analysisId: string; revision: number; excluded: Set<string> }>();
  const [savedReview, setSavedReview] = useState(false);
  const [selection, setSelection] = useState<{ id: string; locate: boolean }>();
  const [showOverlay, setShowOverlay] = useState(true);
  const [opacity, setOpacity] = useState(30);
  const [page, setPage] = useState(1);
  const [layerRevision, setLayerRevision] = useState(0);
  const selectedTask = tasks.data?.find((task) => task.id === taskId);
  const images = useQuery({
    queryKey: ['images', taskId], queryFn: () => imagesApi.list(taskId), enabled: Boolean(selectedTask) && !USE_MOCK,
  });
  const image = images.data?.items.find((row) => row.id === imageId);
  const model = useQuery({ queryKey: ['building-model', userId], queryFn: buildingsApi.model, enabled: !USE_MOCK && !!userId });
  const analysisKey = ['building-analysis', userId, imageId];
  const saved = useQuery({
    queryKey: analysisKey, queryFn: () => buildingsApi.saved(imageId), enabled: !!image && !USE_MOCK,
  });
  const extraction = useMutation({
    mutationFn: ({ source, settings }: { source: string; settings: BuildingOptions }) => buildingsApi.extract(source, settings),
    onSuccess: async (outcome) => {
      await recordResult(outcome);
      resetReview();
    },
  });
  const saveReview = useMutation({
    mutationFn: ({ result, excluded }: { result: BuildingResult; excluded: Set<string> }) => buildingsApi.saveSelection(result, excluded),
    onSuccess: async (outcome) => {
      await recordResult(outcome);
      setReview(undefined);
      setSavedReview(true);
    },
  });
  const result = image && saved.data?.image_id === image.id ? saved.data : undefined;
  const currentDraft = draft?.imageId === imageId ? draft : undefined;
  const threshold = currentDraft?.threshold ?? (result ? String(result.threshold) : defaults.threshold);
  const minArea = currentDraft?.minArea ?? (result ? String(result.min_area_m2) : defaults.minArea);
  const persistedIds = result?.excluded_ids ?? emptyIds;
  const persisted = useMemo(() => new Set(persistedIds), [persistedIds]);
  const excluded = result && review?.analysisId === result.analysis_id && review.revision === result.review_revision
    ? review.excluded : persisted;
  const dirty = excluded.size !== persisted.size || [...excluded].some((id) => !persisted.has(id));
  const features = result?.features;
  const kept = useMemo(() => (features ?? []).filter((feature) => !excluded.has(feature.id)), [features, excluded]);
  const overlay = useMemo<FeatureCollection<Surface, BuildingProperties>>(() => (
    { type: 'FeatureCollection', features: kept }
  ), [kept]);
  const selected = features?.find((row) => row.id === selection?.id);
  const selectedRetained = selected && !excluded.has(selected.id) ? selected : undefined;
  const fieldCheckLink = image && result && selectedRetained && !persisted.has(selectedRetained.id)
    ? { pathname: '/field-checks', search: createSearchParams({
      task: taskId, image: image.id, analysis: result.analysis_id, building: selectedRetained.id,
    }).toString() }
    : undefined;
  const focus = selection?.locate && selected && !excluded.has(selected.id) ? selected.geometry : undefined;
  const area = Math.round(kept.reduce((sum, feature) => sum + feature.properties.area_m2, 0) * 100) / 100;
  const lastPage = Math.max(1, Math.ceil((features?.length ?? 0) / pageSize));
  const activePage = Math.min(page, lastPage);
  const options = { threshold: Number(threshold), min_area_m2: Number(minArea) };
  const valid = threshold !== '' && minArea !== '' &&
    options.threshold >= .1 && options.threshold <= .95 && options.min_area_m2 >= 0 && options.min_area_m2 <= 10_000;
  const busy = extraction.isPending || saveReview.isPending;
  const conflicted = saveReview.error instanceof ApiError && saveReview.error.status === 409;
  const tooLarge = image && model.data?.max_pixels && image.width * image.height > model.data.max_pixels;
  const citation = model.data && referenceUrl(model.data.reference_url);
  const format = (value: number, maximumFractionDigits = 2) => value.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en', { maximumFractionDigits });

  async function recordResult(outcome: BuildingResult) {
    const key = ['building-analysis', userId, outcome.image_id];
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    queryClient.setQueryData(key, outcome);
    void queryClient.invalidateQueries({ queryKey: ['building-stats', userId, taskId] });
  }

  function resetReview() {
    setReview(undefined);
    setSavedReview(false);
    setSelection(undefined);
    setShowOverlay(true);
    setPage(1);
    setLayerRevision((previous) => previous + 1);
  }

  function changeSource(nextTaskId: string, nextImageId = '') {
    const params = new URLSearchParams();
    if (nextTaskId) params.set('taskId', nextTaskId);
    if (nextImageId) params.set('imageId', nextImageId);
    setSearch(params, { replace: true });
    extraction.reset();
    saveReview.reset();
    setDraft(undefined);
    resetReview();
  }

  function run(event: FormEvent) {
    event.preventDefault();
    if (image && valid && model.data?.available && !tooLarge && !busy) {
      extraction.mutate({ source: image.id, settings: options });
    }
  }

  function selectFeature(id: string, locate: boolean) {
    const index = features?.findIndex((feature) => feature.id === id) ?? -1;
    if (index < 0) return;
    setSelection({ id, locate });
    setPage(Math.floor(index / pageSize) + 1);
    if (locate) setShowOverlay(true);
  }

  function toggleExcluded(id: string) {
    const next = new Set(excluded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateReview(next);
  }

  function updateReview(next: Set<string>) {
    if (!result || busy) return;
    setReview({ analysisId: result.analysis_id, revision: result.review_revision, excluded: next });
    setSavedReview(false);
    setLayerRevision((previous) => previous + 1);
  }

  async function reloadReview() {
    const refreshed = await saved.refetch();
    if (refreshed.isError) return;
    saveReview.reset();
    resetReview();
  }

  function exportResult(kind: 'geojson' | 'csv') {
    if (!result || !image) return;
    const stem = image.filename.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 65);
    const filename = `${stem || 'imagery'}-buildings.${kind}`;
    if (kind === 'geojson') {
      saveFieldFile(exportGeoJson(result, kept, area), filename, 'application/geo+json;charset=utf-8');
      return;
    }
    const rows = kept.map(({ properties }) => [csvCell(properties.building_id), properties.area_m2, properties.score].join(','));
    saveFieldFile('\uFEFF' + ['building_id,area_m2,model_score', ...rows].join('\r\n') + '\r\n', filename, 'text/csv;charset=utf-8');
  }

  function mapStyle(feature?: { id?: string | number }): PathOptions {
    const active = feature?.id === selection?.id;
    const tone = gisColor(active ? '--gis-warning' : '--gis-success');
    return { color: tone, weight: active ? 3 : 1.5, opacity: 1,
      fillColor: tone, fillOpacity: opacity / 100 };
  }

  return (
    <section className="survey-workspace building-extraction mx-auto w-full max-w-[1500px] space-y-4 p-4 md:p-6">
      <header className="survey-header flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="survey-heading">
            <span className="survey-tool-icon" aria-hidden="true"><Building2 size={22} strokeWidth={1.7} /></span>
            <h1>{text.title}</h1>
          </div>
          <p className="text-sm text-ink-2">{text.intro}</p>
        </div>
        {model.data && <span className="building-status rounded border px-2.5 py-1 text-xs font-medium" data-ready={model.data.available}>
          {model.data.available ? text.available : text.unavailable}
        </span>}
      </header>

      {USE_MOCK ? <p className={panel}>{text.mock}</p> : <>
        <div className="grid gap-4 lg:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[21rem_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <form onSubmit={run} className={`${panel} space-y-3.5`}>
              <h2 className="font-semibold">{text.inputs}</h2>
              <div className="space-y-1.5 text-sm font-medium">
                <label htmlFor="building-task" className="block">{text.task}</label>
                <select id="building-task" className={control} value={taskId} disabled={busy || tasks.isPending} onChange={(event) => changeSource(event.target.value)}>
                  <option value="">{text.chooseTask}</option>
                  {tasks.data?.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}
                </select>
              </div>
              {tasks.isError && <p className="text-xs text-danger" role="alert">{text.tasksError} <button type="button" className="underline" onClick={() => void tasks.refetch()}>{text.retry}</button></p>}
              {tasks.data?.length === 0 && <p className="text-xs text-ink-2">{text.noTasks}</p>}
              <div className="space-y-1.5 text-sm font-medium">
                <label htmlFor="building-image" className="block">{text.image}</label>
                <select id="building-image" className={control} value={imageId} disabled={busy || !images.data?.items.length} onChange={(event) => changeSource(taskId, event.target.value)}>
                  <option value="">{text.chooseImage}</option>
                  {images.data?.items.map((row) => <option key={row.id} value={row.id}>{row.filename}</option>)}
                </select>
              </div>
              {images.isError && <p className="text-xs text-danger" role="alert">{text.imageError} <button type="button" className="underline" onClick={() => void images.refetch()}>{text.retry}</button></p>}
              {selectedTask && images.data?.items.length === 0 && <p className="text-xs text-ink-2">{text.noImages} <Link className="underline" to={`/tasks/${selectedTask.id}/upload`}>{text.viewTask}</Link></p>}
              {image && <p className="text-xs text-ink-2">
                {format(image.width, 0)} × {format(image.height, 0)} px · {formatImageResolution(image.resolution_m)}
              </p>}

              <div className="grid grid-cols-2 gap-2.5">
                <div className="min-w-0 space-y-1.5 text-sm font-medium">
                  <label htmlFor="building-threshold" className="block">{text.threshold}</label>
                  <input id="building-threshold" className={control} required type="number" min="0.1" max="0.95" step="any" value={threshold} disabled={busy}
                    aria-describedby="building-threshold-hint" onChange={(event) => setDraft({ ...currentDraft, imageId, threshold: event.target.value })} />
                  <span id="building-threshold-hint" className="block text-xs font-normal text-ink-2">{text.thresholdHint}</span>
                </div>
                <div className="min-w-0 space-y-1.5 text-sm font-medium">
                  <label htmlFor="building-min-area" className="block">{text.areaFilter}</label>
                  <input id="building-min-area" className={control} required type="number" min="0" max="10000" step="any" value={minArea} disabled={busy}
                    aria-describedby="building-min-area-hint" onChange={(event) => setDraft({ ...currentDraft, imageId, minArea: event.target.value })} />
                  <span id="building-min-area-hint" className="block text-xs font-normal text-ink-2">{text.areaHint}</span>
                </div>
              </div>
              {!valid && <p role="alert" className="text-xs text-danger">{text.invalid}</p>}
              {tooLarge ? <p role="alert" className="text-xs text-danger">{text.tooLarge}</p> : null}
              {result && <p className="text-xs text-ink-2" id="building-rerun-hint">{text.replaceResult}</p>}
              <button type="submit" disabled={busy || !image || !valid || !model.data?.available || !!tooLarge}
                aria-describedby={result ? 'building-rerun-hint' : undefined}
                className="building-primary flex min-h-10 w-full items-center justify-center gap-2 rounded px-3 text-sm font-semibold text-on-accent disabled:opacity-55">
                <ScanLine size={16} aria-hidden="true" />{result ? text.rerun : text.run}
              </button>
              {extraction.isPending && <p role="status" className="text-xs leading-5 text-ink-2">{text.running}</p>}
              {extraction.isError && <p role="alert" className="text-sm text-danger"><strong>{text.errorRun}</strong> · {extraction.error.message}</p>}
            </form>

            <section className={`${panel} space-y-2`} aria-labelledby="building-model-heading">
              <h2 id="building-model-heading" className="font-semibold">{text.model}</h2>
              {model.isPending && <p role="status" className="text-xs text-ink-2">{text.modelLoading}</p>}
              {model.isError && <p role="alert" className="text-xs text-danger">{text.modelError} <button type="button" className="underline" onClick={() => void model.refetch()}>{text.retry}</button></p>}
              {model.data && <>
                <p className="break-words text-sm font-semibold">{model.data.name}</p>
                <p className="break-words text-xs text-ink-2">{model.data.architecture}</p>
                <dl className="building-model-meta text-xs">
                  <dt>{text.training}</dt><dd>{model.data.training_data}</dd>
                  <dt>{text.nominal}</dt><dd>{formatImageResolution(model.data.nominal_resolution_m)}</dd>
                  <dt>{text.pixelLimit}</dt><dd>{format(model.data.max_pixels, 0)} px</dd>
                </dl>
                {citation && <a className="inline-flex items-center gap-1.5 text-xs font-medium underline" href={citation} target="_blank" rel="noreferrer">
                  {text.reference}<ExternalLink size={13} aria-hidden="true" />
                </a>}
                {!model.data.available && <button type="button" className={`ml-2 ${action}`} onClick={() => void model.refetch()}>{text.retry}</button>}
              </>}
            </section>
          </div>

          <section className={`${panel} space-y-3`} aria-labelledby="building-map-heading">
            <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <h2 id="building-map-heading" className="font-semibold">{text.map}</h2>
              {result && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                <label className="inline-flex items-center gap-2"><input type="checkbox" checked={showOverlay} onChange={(event) => setShowOverlay(event.target.checked)} />{text.overlays}</label>
                <label className="inline-flex items-center gap-2"><span>{text.opacity}</span><input type="range" className="w-20" min="0" max="100" value={opacity} disabled={!showOverlay}
                  onChange={(event) => setOpacity(Number(event.target.value))} /><span aria-hidden="true">{opacity}%</span></label>
              </div>}
            </header>
            {selectedTask && image ? (
              <SurveyMap task={selectedTask} scene={image} focus={focus}>
                {showOverlay && kept.length > 0 && <GeoJSON key={`${result?.analysis_id}:${result?.review_revision}:${layerRevision}`} data={overlay} style={mapStyle}
                  onEachFeature={(feature, layer) => {
                    const id = String(feature.id);
                    layer.on('click', () => selectFeature(id, false));
                  }} />}
              </SurveyMap>
            ) : <div className="building-map-placeholder grid min-h-64 place-items-center rounded border p-5 text-center text-sm text-ink-2">{text.imagery}</div>}
            {image && saved.isPending && <p className="text-xs text-ink-2" role="status">{text.savedLoading}</p>}
            {image && saved.isError && <p className="text-xs text-danger" role="alert">{text.savedError} <button type="button" className="underline" onClick={() => void saved.refetch()}>{text.retry}</button></p>}
            {result ? <div className="space-y-3">
              <p className="text-xs text-ink-2" role="status">{text.completed} · {format(result.elapsed_ms / 1000, 1)} {text.seconds} · {text.threshold} {format(result.threshold)}</p>
              <dl className="building-summary grid grid-cols-2 gap-2 xl:grid-cols-4">
                {[[text.candidates, format(result.candidate_count, 0)], [text.retained, format(kept.length, 0)],
                  [text.excluded, format(excluded.size, 0)], [text.totalArea, `${format(area)} m²`]].map(([label, value]) => (
                  <div key={label} className="min-w-0 rounded border p-2.5"><dt>{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            </div> : image && !busy && saved.isSuccess && <p className="text-xs text-ink-2">{text.selectFirst}</p>}
          </section>
        </div>

        <section className={`${panel} space-y-3`} aria-labelledby="building-results-heading">
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="building-results-heading" className="font-semibold">{text.list}</h2>
              {result && <p className="mt-1 text-xs text-ink-2">{text.listHint}</p>}
            </div>
            {result && <div className="flex flex-wrap gap-2">
              {excluded.size > 0 && <button type="button" className={action} disabled={busy} onClick={() => updateReview(new Set())}>{text.restoreAll}</button>}
              <button type="button" className={action} disabled={!dirty || busy || conflicted} onClick={() => saveReview.mutate({ result, excluded })}>
                <Save size={14} aria-hidden="true" />{text.saveReview}
              </button>
              <button type="button" className={action} onClick={() => exportResult('geojson')}><Download size={14} aria-hidden="true" />{text.geojson}</button>
              <button type="button" className={action} onClick={() => exportResult('csv')}><Download size={14} aria-hidden="true" />{text.csv}</button>
            </div>}
          </header>
          {saveReview.isPending ? <p className="text-xs text-ink-2" role="status">{text.saving}</p>
            : dirty ? <p className="text-xs text-ink-2" role="status">{text.pendingReview}</p>
              : savedReview && <p className="text-xs text-ink-2" role="status">{text.savedReview}</p>}
          {saveReview.isError && <p className="text-xs text-danger" role="alert">
            {conflicted ? text.reviewConflict : <>{text.reviewError} · {saveReview.error.message}</>}
            {conflicted && <button type="button" className="ml-2 underline" disabled={saved.isFetching} onClick={() => void reloadReview()}>{text.reloadReview}</button>}
          </p>}
          {selectedRetained && <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold">{selectedRetained.properties.building_id}</span>
            {fieldCheckLink && !busy ? <Link to={fieldCheckLink} className={action}>
              <MapPinPlus size={14} aria-hidden="true" />{text.fieldCheck}
            </Link> : !busy && <p className="text-ink-2">{text.fieldSaveFirst}</p>}
          </div>}
          {!result && <p className="text-sm text-ink-2">{text.noResult}</p>}
          {result && !features?.length && <p className="text-sm text-ink-2" role="status">{text.emptyResult}</p>}
          {Boolean(features?.length) && <>
            <div className="overflow-x-auto">
              <table className="building-table w-full min-w-76 text-left text-sm" aria-labelledby="building-results-heading">
                <thead><tr>{[text.id, text.area, text.score, text.action].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody>{features?.slice((activePage - 1) * pageSize, activePage * pageSize).map((row) => {
                  const omitted = excluded.has(row.id);
                  const label = row.properties.building_id;
                  return <tr key={row.id} data-selected={selection?.id === row.id} data-excluded={omitted}>
                    <td><button type="button" className="building-locate font-semibold underline underline-offset-3" aria-pressed={selection?.id === row.id}
                      disabled={omitted} onClick={() => selectFeature(row.id, true)}>{label}</button></td>
                    <td>{format(row.properties.area_m2)}</td><td>{format(row.properties.score * 100, 1)}%</td>
                    <td><button type="button" className={action} disabled={busy} aria-label={`${omitted ? text.restore : text.exclude} ${label}`} onClick={() => toggleExcluded(row.id)}>
                      {omitted ? text.restore : text.exclude}
                    </button></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            {lastPage > 1 && <nav className="flex justify-end items-center gap-2 text-xs" aria-label={text.list}>
              <button type="button" className={action} disabled={activePage === 1} aria-label={text.previous} onClick={() => setPage(activePage - 1)}><ChevronLeft size={15} aria-hidden="true" /></button>
              <span aria-live="polite">{activePage} / {lastPage}</span>
              <button type="button" className={action} disabled={activePage === lastPage} aria-label={text.next} onClick={() => setPage(activePage + 1)}><ChevronRight size={15} aria-hidden="true" /></button>
            </nav>}
          </>}
          {result && <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="text-xs leading-5 text-ink-2">{text.auditNote} {text.exportNote}</p>
            <Link className="text-xs font-semibold underline" to={`/tasks/${encodeURIComponent(taskId)}/stats`}>{text.stats}</Link>
          </div>}
        </section>
      </>}
    </section>
  );
}
