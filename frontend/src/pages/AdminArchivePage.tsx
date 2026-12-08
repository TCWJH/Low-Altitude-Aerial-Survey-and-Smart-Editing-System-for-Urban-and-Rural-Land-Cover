import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  History,
  Map as MapIcon,
  Search,
} from 'lucide-react';
import {
  exportApi,
  polygonsApi,
  statsApi,
  tasksApi,
  versionsApi,
} from '../api/endpoints';
import { DEMO_USERS } from '../api/mockServer';
import { CHANGE_TYPE_LABELS, LAND_COVER_MAP } from '../constants/landCover';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import {
  ApiError,
  type BBox,
  type PolygonFeature,
  type Stats,
  type Task,
  type TaskStatus,
  type Version,
} from '../types/api';

const SURVEYOR_EDIT_TYPES = new Set(['create', 'update', 'delete', 'restore']);

const STATUS_SWATCH_COLOR: Record<TaskStatus, string> = {
  pending: 'var(--gis-ink-muted)',
  uploading: 'var(--gis-accent)',
  inferring: 'var(--gis-warning)',
  reviewing: 'var(--gis-accent-ink)',
  done: 'var(--gis-success)',
  failed: 'var(--gis-danger)',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

function formatBBoxCompact(bbox: BBox | null): string {
  if (!bbox) return '—';
  return `${bbox[0].toFixed(3)}°E–${bbox[2].toFixed(3)}°E, ${bbox[1].toFixed(3)}°N–${bbox[3].toFixed(3)}°N`;
}

function resolveUser(username?: string | null, fallbackName?: string | null): {
  name: string;
  username: string;
} {
  if (!username) {
    return { name: fallbackName ?? '—', username: '' };
  }
  const found = DEMO_USERS.find((u) => u.username === username);
  return {
    name: found?.display_name ?? fallbackName ?? username,
    username,
  };
}

function extractCustody(task: Task, versions: Version[]) {
  const editEntries = versions.filter((v) => SURVEYOR_EDIT_TYPES.has(v.change_type));
  const lastEdit = editEntries[0] ?? null;
  const submitEntry = versions.find((v) => v.change_type === 'submit') ?? null;
  const approveEntry = versions.find((v) => v.change_type === 'approve') ?? null;

  const surveyor = resolveUser(task.owner.username, task.assignee);
  const reviewerUsername =
    approveEntry?.changed_by?.username ??
    (task.last_review?.action === 'approve' ? task.last_review.by.username : null);
  const reviewer = resolveUser(reviewerUsername, '—');

  return {
    surveyor,
    reviewer,
    modifiedAt: lastEdit?.changed_at ?? null,
    submittedAt: submitEntry?.changed_at ?? null,
    approvedAt:
      approveEntry?.changed_at ??
      (task.last_review?.action === 'approve' ? task.last_review.at : task.updated_at),
    approvalComment:
      approveEntry?.change_log ??
      (task.last_review?.action === 'approve' ? task.last_review.comment : null),
    editCount: editEntries.length,
  };
}

function DeliverableFootprintPreview({
  features,
  bbox,
}: {
  features: PolygonFeature[];
  bbox: BBox | null;
}) {
  const paths = useMemo(() => {
    if (!bbox || features.length === 0) return [];
    const [minLng, minLat, maxLng, maxLat] = bbox;
    const lngSpan = Math.max(1e-7, maxLng - minLng);
    const latSpan = Math.max(1e-7, maxLat - minLat);
    const pad = 12;
    const w = 240 - pad * 2;
    const h = 160 - pad * 2;

    return features.map((f) => {
      const polys =
        f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      const cmds: string[] = [];
      for (const poly of polys) {
        for (const ring of poly) {
          ring.forEach(([lng, lat], idx) => {
            const x = pad + ((lng - minLng) / lngSpan) * w;
            const y = pad + ((maxLat - lat) / latSpan) * h;
            cmds.push(`${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
          });
          cmds.push('Z');
        }
      }
      return {
        id: f.id,
        d: cmds.join(' '),
        color: LAND_COVER_MAP[f.properties.class_id].color,
        stroke: LAND_COVER_MAP[f.properties.class_id].borderColor,
      };
    });
  }, [features, bbox]);

  return (
    <div className="relative w-full aspect-[3/2] rounded border border-line bg-canvas overflow-hidden">
      <svg viewBox="0 0 240 160" className="w-full h-full">
        {/* Subtle satellite graticule backdrop */}
        <defs>
          <pattern id="archive-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path
              d="M 24 0 L 0 0 0 24"
              fill="none"
              stroke="rgba(148,163,184,0.14)"
              strokeWidth="0.7"
            />
          </pattern>
        </defs>
        <rect width="240" height="160" fill="url(#archive-grid)" />
        {paths.map((p) => (
          <path
            key={p.id}
            d={p.d}
            fill={p.color}
            fillOpacity={0.72}
            stroke={p.stroke}
            strokeWidth={1.1}
          />
        ))}
      </svg>
      <div className="absolute left-2 bottom-1.5 px-1.5 py-0.5 rounded bg-overlay text-[10px] font-mono-tabular text-on-accent">
        {features.length} 块成品矢量
      </div>
    </div>
  );
}

export function AdminArchivePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const pushToast = useToastStore((s) => s.push);
  const { lang, statusLabel, classLabel } = useI18n();
  const isEn = lang === 'en';

  const [activeTab, setActiveTab] = useState<'deliverables' | 'oversight'>('deliverables');
  const [keyword, setKeyword] = useState('');
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['admin-archive', 'tasks', user?.id],
    queryFn: () => tasksApi.list({ page: 1, page_size: 100 }),
    enabled: Boolean(user),
  });

  const allTasks = useMemo(() => tasksQuery.data?.items ?? [], [tasksQuery.data]);
  const doneTasks = useMemo(
    () =>
      allTasks
        .filter((t) => t.status === 'done')
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [allTasks],
  );
  const inProgressTasks = useMemo(
    () =>
      allTasks
        .filter((t) => t.status !== 'done')
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [allTasks],
  );

  // Batch fetch versions, stats, and polygons for all archived final deliverables
  const versionsQueries = useQueries({
    queries: doneTasks.map((task) => ({
      queryKey: ['archive-versions', task.id],
      queryFn: () => versionsApi.list(task.id),
      enabled: Boolean(user),
    })),
  });

  const statsQueries = useQueries({
    queries: doneTasks.map((task) => ({
      queryKey: ['archive-stats', task.id],
      queryFn: () => statsApi.get(task.id),
      enabled: Boolean(user),
    })),
  });

  const polygonsQueries = useQueries({
    queries: doneTasks.map((task) => ({
      queryKey: ['archive-polygons', task.id],
      queryFn: () => polygonsApi.list(task.id),
      enabled: Boolean(user),
    })),
  });

  const enrichedDeliverables = useMemo(() => {
    return doneTasks.map((task, idx) => {
      const versions = versionsQueries[idx]?.data?.items ?? [];
      const stats: Stats | null = statsQueries[idx]?.data ?? null;
      const features = polygonsQueries[idx]?.data?.features ?? [];
      const custody = extractCustody(task, versions);
      return { task, versions, stats, features, custody };
    });
  }, [doneTasks, versionsQueries, statsQueries, polygonsQueries]);

  const filteredDeliverables = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return enrichedDeliverables;
    return enrichedDeliverables.filter(({ task, custody }) => {
      return (
        task.name.toLowerCase().includes(kw) ||
        custody.surveyor.name.toLowerCase().includes(kw) ||
        custody.surveyor.username.toLowerCase().includes(kw) ||
        custody.reviewer.name.toLowerCase().includes(kw) ||
        custody.reviewer.username.toLowerCase().includes(kw) ||
        (custody.approvalComment ?? '').toLowerCase().includes(kw)
      );
    });
  }, [enrichedDeliverables, keyword]);

  const filteredOversight = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return inProgressTasks;
    return inProgressTasks.filter(
      (t) =>
        t.name.toLowerCase().includes(kw) ||
        (t.assignee ?? '').toLowerCase().includes(kw) ||
        t.owner.username.toLowerCase().includes(kw),
    );
  }, [inProgressTasks, keyword]);

  const summary = useMemo(() => {
    const totalAreaMu = enrichedDeliverables.reduce(
      (sum, d) => sum + (d.stats?.total_area_mu ?? 0),
      0,
    );
    const totalPolygons = enrichedDeliverables.reduce((sum, d) => sum + d.features.length, 0);
    return {
      doneCount: doneTasks.length,
      totalAreaMu,
      totalPolygons,
      inProgressCount: inProgressTasks.length,
    };
  }, [doneTasks.length, enrichedDeliverables, inProgressTasks.length]);

  const handleExport = async (taskId: string, format: 'geojson' | 'kml') => {
    const key = `${taskId}:${format}`;
    setExportingKey(key);
    try {
      const { blob, filename } = await exportApi.downloadVector(taskId, {
        format,
        crs: 'EPSG:4326',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      pushToast('success', isEn ? 'Deliverable exported' : '成品成果已导出', filename);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('warning', isEn ? 'Export notice' : '导出提示', msg);
    } finally {
      setExportingKey(null);
    }
  };

  return (
    <div className="max-w-[1680px] mx-auto px-5 lg:px-8 py-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-ink">
            {isEn ? 'Final Deliverables Archive' : '终审成品归档中心'}
          </h1>
          <p className="text-xs text-ink-3 mt-0.5">
            {isEn
              ? 'Approved land-cover deliverables with complete surveyor & reviewer custody provenance. Process editing and reviewing are handled strictly by surveyors and reviewers.'
              : '集中接收经审核员终审通过的地表覆盖最终成果，完整留存调查员、审核员及修改/提交/审核时间链，不介入中间作业流程。'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => navigate('/stats')}
          className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-ink bg-surface border border-line-strong hover:bg-subtle rounded transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span>{isEn ? 'Cross-Area Statistics' : '全局成果面积汇总'}</span>
        </button>
      </div>

      {/* 4-Column Architectural Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-line rounded bg-surface divide-y lg:divide-y-0 lg:divide-x divide-line">
        <div className="px-4 py-3">
          <div className="text-[11.5px] text-ink-3">
            {isEn ? 'Archived Deliverables' : '终审归档成品'}
          </div>
          <div className="mt-1 font-mono-tabular text-[20px] font-semibold text-success">
            {summary.doneCount}
            <span className="text-xs font-normal text-ink-3 ml-1.5">
              {isEn ? 'deliverables' : '项'}
            </span>
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11.5px] text-ink-3">
            {isEn ? 'Archived Total Area' : '累计归档总面积'}
          </div>
          <div className="mt-1 font-mono-tabular text-[20px] font-semibold text-ink">
            {summary.totalAreaMu.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}
            <span className="text-xs font-normal text-ink-3 ml-1.5">
              {isEn ? 'mu' : '亩'}
            </span>
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11.5px] text-ink-3">
            {isEn ? 'Verified Vector Parcels' : '已验收矢量图斑'}
          </div>
          <div className="mt-1 font-mono-tabular text-[20px] font-semibold text-ink">
            {summary.totalPolygons}
            <span className="text-xs font-normal text-ink-3 ml-1.5">
              {isEn ? 'parcels' : '块'}
            </span>
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-[11.5px] text-ink-3">
            {isEn ? 'In-Progress Pipeline (Read-Only)' : '在制流程任务（只读监管）'}
          </div>
          <div className="mt-1 font-mono-tabular text-[20px] font-semibold text-ink-2">
            {summary.inProgressCount}
            <span className="text-xs font-normal text-ink-3 ml-1.5">
              {isEn ? 'tasks' : '项'}
            </span>
          </div>
        </div>
      </div>

      {/* Tabs + Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('deliverables')}
            className={`pb-2.5 text-[13px] border-b-2 -mb-px whitespace-nowrap transition-colors cursor-pointer ${
              activeTab === 'deliverables'
                ? 'border-accent text-ink font-medium'
                : 'border-transparent text-ink-2 hover:text-ink'
            }`}
          >
            {isEn ? 'Approved Final Deliverables' : '终审成品交付库'}
            <span className="ml-1.5 font-mono-tabular text-[11.5px] text-ink-3">
              {doneTasks.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('oversight')}
            className={`pb-2.5 text-[13px] border-b-2 -mb-px whitespace-nowrap transition-colors cursor-pointer ${
              activeTab === 'oversight'
                ? 'border-accent text-ink font-medium'
                : 'border-transparent text-ink-2 hover:text-ink'
            }`}
          >
            {isEn ? 'In-Progress Oversight (Read-Only)' : '在制任务只读监控'}
            <span className="ml-1.5 font-mono-tabular text-[11.5px] text-ink-3">
              {inProgressTasks.length}
            </span>
          </button>
        </div>

        <div className="relative w-full sm:w-72 mb-2">
          <Search className="w-3.5 h-3.5 text-ink-3 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={
              isEn
                ? 'Search deliverable, surveyor, or reviewer'
                : '搜索成品测区名称、调查员或审核员'
            }
            className="w-full h-8 pl-8 pr-3 text-xs bg-surface border border-line-strong rounded focus:outline-none focus:border-accent"
          />
        </div>
      </div>

      {/* TAB 1: Final Approved Deliverables */}
      {activeTab === 'deliverables' ? (
        tasksQuery.isLoading ? (
          <div className="bg-surface border border-line rounded p-8 text-center text-xs text-ink-3">
            {isEn ? 'Loading archived deliverables...' : '正在加载终审归档成品...'}
          </div>
        ) : filteredDeliverables.length === 0 ? (
          <div className="bg-surface border border-line rounded p-10 text-center text-xs text-ink-3">
            {isEn
              ? 'No archived final deliverables match your filter.'
              : '暂无匹配的终审归档成品。待审核员通过任务后将自动入库至此。'}
          </div>
        ) : (
          <div className="space-y-4">
            {filteredDeliverables.map(({ task, versions, stats, features, custody }) => {
              const expanded = expandedTaskId === task.id;
              return (
                <article
                  key={task.id}
                  className="bg-surface border border-line rounded overflow-hidden"
                >
                  <div className="p-4 lg:p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    {/* Left 3 cols: Deliverable Vector Footprint Product Preview */}
                    <div className="lg:col-span-3 space-y-2">
                      <DeliverableFootprintPreview features={features} bbox={task.bbox} />
                      <div className="flex items-center justify-between text-[11px] font-mono-tabular text-ink-2">
                        <span>
                          {stats ? `${stats.total_area_mu.toFixed(1)} 亩` : '—'}
                        </span>
                        <span>
                          {task.image_count} {isEn ? 'scenes' : '景影像'} · v{task.current_version}
                        </span>
                      </div>
                    </div>

                    {/* Center 6 cols: Deliverable Title + Complete Custody Provenance Table */}
                    <div className="lg:col-span-6 space-y-3 min-w-0">
                      <div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="text-[15px] font-semibold text-ink leading-snug">
                            {task.name}
                          </h2>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{isEn ? 'Approved Deliverable' : '已终审归档'}</span>
                          </span>
                        </div>
                        <div className="mt-1 text-[11.5px] font-mono-tabular text-ink-3">
                          {task.id} · WGS84: {formatBBoxCompact(task.bbox)}
                        </div>
                      </div>

                      {/* Complete Chain-of-Custody Grid: Surveyor / Reviewer / Modified / Submitted / Approved */}
                      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2.5 pt-2.5 border-t border-line text-xs">
                        <div>
                          <dt className="text-[11px] text-ink-3">
                            {isEn ? 'Surveyor' : '调查员'}
                          </dt>
                          <dd className="mt-0.5 font-medium text-ink">
                            {custody.surveyor.name}
                            {custody.surveyor.username && (
                              <span className="ml-1 font-mono-tabular text-[11px] font-normal text-ink-3">
                                ({custody.surveyor.username})
                              </span>
                            )}
                          </dd>
                        </div>

                        <div>
                          <dt className="text-[11px] text-ink-3">
                            {isEn ? 'Reviewer' : '审核员'}
                          </dt>
                          <dd className="mt-0.5 font-medium text-ink">
                            {custody.reviewer.name}
                            {custody.reviewer.username && (
                              <span className="ml-1 font-mono-tabular text-[11px] font-normal text-ink-3">
                                ({custody.reviewer.username})
                              </span>
                            )}
                          </dd>
                        </div>

                        <div>
                          <dt className="text-[11px] text-ink-3">
                            {isEn ? 'Manual Revisions' : '人工修正次数'}
                          </dt>
                          <dd className="mt-0.5 font-mono-tabular text-ink">
                            {custody.editCount} {isEn ? 'edits' : '次修正'}
                          </dd>
                        </div>

                        <div>
                          <dt className="text-[11px] text-ink-3">
                            {isEn ? 'Last Modified' : '修改时间'}
                          </dt>
                          <dd className="mt-0.5 font-mono-tabular text-ink">
                            {formatDateTime(custody.modifiedAt)}
                          </dd>
                        </div>

                        <div>
                          <dt className="text-[11px] text-ink-3">
                            {isEn ? 'Submitted At' : '提交时间'}
                          </dt>
                          <dd className="mt-0.5 font-mono-tabular text-ink">
                            {formatDateTime(custody.submittedAt)}
                          </dd>
                        </div>

                        <div>
                          <dt className="text-[11px] text-ink-3">
                            {isEn ? 'Approved At' : '审核时间'}
                          </dt>
                          <dd className="mt-0.5 font-mono-tabular font-medium text-success">
                            {formatDateTime(custody.approvedAt)}
                          </dd>
                        </div>
                      </dl>

                      {/* 7-Class Composition Bar */}
                      {stats && stats.items.length > 0 && (
                        <div className="pt-1 space-y-1.5">
                          <div className="h-2 w-full rounded-sm overflow-hidden flex bg-subtle">
                            {stats.items
                              .filter((it) => it.ratio > 0)
                              .map((it) => (
                                <div
                                  key={it.class_id}
                                  style={{
                                    width: `${Math.max(1.5, it.ratio * 100)}%`,
                                    backgroundColor: LAND_COVER_MAP[it.class_id].color,
                                  }}
                                  title={`${classLabel(it.class_id)}: ${it.area_mu.toFixed(1)} 亩 (${(
                                    it.ratio * 100
                                  ).toFixed(1)}%)`}
                                />
                              ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-2">
                            {stats.items
                              .filter((it) => it.polygon_count > 0)
                              .sort((a, b) => b.ratio - a.ratio)
                              .slice(0, 4)
                              .map((it) => (
                                <span
                                  key={it.class_id}
                                  className="inline-flex items-center gap-1 font-mono-tabular"
                                >
                                  <span
                                    className="w-2 h-2 rounded-[1px]"
                                    style={{ backgroundColor: LAND_COVER_MAP[it.class_id].color }}
                                  />
                                  <span>{classLabel(it.class_id)}</span>
                                  <span>{(it.ratio * 100).toFixed(1)}%</span>
                                </span>
                              ))}
                          </div>
                        </div>
                      )}

                      {custody.approvalComment && (
                        <div className="text-xs text-ink-2 pt-1 leading-relaxed">
                          <span className="text-ink-3">
                            {isEn ? 'Approval note: ' : '终审结论：'}
                          </span>
                          {custody.approvalComment}
                        </div>
                      )}
                    </div>

                    {/* Right 3 cols: Deliverable Inspection & Export Actions (Zero Edit/Review Actions) */}
                    <div className="lg:col-span-3 flex flex-col gap-2 lg:pl-4 lg:border-l border-line">
                      <button
                        type="button"
                        onClick={() => navigate(`/archive/${task.id}`)}
                        className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-on-accent bg-accent hover:bg-accent-hover rounded transition-colors cursor-pointer"
                      >
                        <MapIcon className="w-3.5 h-3.5" />
                        <span>{isEn ? 'Inspect Final Map' : '查看成品卫星成果图'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => navigate(`/tasks/${task.id}/stats`)}
                        className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-ink bg-surface border border-line-strong hover:bg-subtle rounded transition-colors cursor-pointer"
                      >
                        <BarChart3 className="w-3.5 h-3.5" />
                        <span>{isEn ? 'Area Breakdown & Report' : '查看面积统计报表'}</span>
                      </button>

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={exportingKey === `${task.id}:geojson`}
                          onClick={() => handleExport(task.id, 'geojson')}
                          className="h-8 px-2 inline-flex items-center justify-center gap-1 text-xs text-ink-2 bg-subtle hover:bg-subtle border border-line rounded transition-colors cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>GeoJSON</span>
                        </button>
                        <button
                          type="button"
                          disabled={exportingKey === `${task.id}:kml`}
                          onClick={() => handleExport(task.id, 'kml')}
                          className="h-8 px-2 inline-flex items-center justify-center gap-1 text-xs text-ink-2 bg-subtle hover:bg-subtle border border-line rounded transition-colors cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>KML</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setExpandedTaskId(expanded ? null : task.id)}
                        className="w-full h-7 px-2 inline-flex items-center justify-center gap-1 text-[11.5px] text-ink-2 hover:text-ink cursor-pointer"
                      >
                        <History className="w-3 h-3" />
                        <span>
                          {expanded
                            ? isEn
                              ? 'Hide Custody Timeline'
                              : '收起全链路溯源'
                            : isEn
                              ? `Custody Timeline (${versions.length})`
                              : `展开全链路溯源 (${versions.length})`}
                        </span>
                        {expanded ? (
                          <ChevronUp className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Expandable Complete Custody Timeline */}
                  {expanded && (
                    <div className="px-5 py-3.5 bg-subtle border-t border-line">
                      <div className="text-[11.5px] font-semibold text-ink mb-2.5">
                        {isEn ? 'Full Chain-of-Custody Audit Trail' : '完整流转与修改溯源时间轴'}
                      </div>
                      <div className="space-y-2 text-xs">
                        {versions.map((v, i) => {
                          const actor = v.changed_by
                            ? resolveUser(v.changed_by.username)
                            : { name: 'AI 分割模型', username: '' };
                          return (
                            <div
                              key={`${v.version}-${v.change_type}-${i}`}
                              className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 border-b border-line last:border-b-0"
                            >
                              <div className="flex flex-wrap items-baseline gap-2 min-w-0">
                                <span className="font-mono-tabular text-[11px] text-ink-3">
                                  {formatDateTime(v.changed_at)}
                                </span>
                                <span className="font-mono-tabular text-[11px] font-semibold text-ink">
                                  v{v.version}
                                </span>
                                <span
                                  className={`font-medium ${
                                    v.change_type === 'approve'
                                      ? 'text-success'
                                      : v.change_type === 'reject'
                                        ? 'text-danger'
                                        : 'text-accent-ink'
                                  }`}
                                >
                                  {CHANGE_TYPE_LABELS[v.change_type]}
                                </span>
                                <span className="text-ink-2">{v.change_log ?? '—'}</span>
                              </div>
                              <span className="text-[11px] text-ink-3 shrink-0">
                                {actor.name}
                                {actor.username ? ` (${actor.username})` : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )
      ) : (
        /* TAB 2: Pure Read-Only Pipeline Oversight Table (Zero Operational Buttons) */
        <div className="bg-surface border border-line rounded overflow-hidden">
          <div className="px-4 py-2.5 bg-subtle border-b border-line text-xs text-ink-2">
            {isEn
              ? 'Read-only status overview of surveys still in fieldwork, inference, or review. Deliverables automatically enter the Approved Archive once signed off by a reviewer.'
              : '以下为调查员与审核员正在流转中的在制任务（管理员仅作进度监督，不执行编辑或审核操作；终审通过后将自动进入成品归档库）。'}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-subtle border-b border-line text-[11.5px] font-medium text-ink-2">
                  <th className="py-2.5 pl-4 pr-3">{isEn ? 'Survey Task' : '在制任务'}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{isEn ? 'Stage' : '当前阶段'}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{isEn ? 'Surveyor' : '负责调查员'}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{isEn ? 'Imagery' : '影像景数'}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{isEn ? 'Last Activity' : '最近动态时间'}</th>
                  <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                    {isEn ? 'Deadline' : '计划截止'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredOversight.map((task) => {
                  const surveyor = resolveUser(task.owner.username, task.assignee);
                  return (
                    <tr key={task.id} className="hover:bg-subtle">
                      <td className="py-3 pl-4 pr-3">
                        <div className="font-medium text-ink">{task.name}</div>
                        <div className="text-[11px] font-mono-tabular text-ink-3 mt-0.5">
                          {task.id}
                          {task.current_version > 0 ? ` · v${task.current_version}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                          <span
                            className="w-1.5 h-1.5 rounded-[1px]"
                            style={{ backgroundColor: STATUS_SWATCH_COLOR[task.status] }}
                          />
                          <span>{statusLabel(task.status)}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-ink-2">
                        {surveyor.name}
                        <span className="ml-1 font-mono-tabular text-[11px] text-ink-3">
                          ({surveyor.username})
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-ink-2 whitespace-nowrap">
                        {task.image_count} 景
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-ink-2 whitespace-nowrap">
                        {formatDateTime(task.updated_at)}
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right font-mono-tabular text-ink-2 whitespace-nowrap">
                        {task.deadline ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
