import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MultiPolygon, Polygon } from 'geojson';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Eye,
  EyeOff,
  History,
  Layers,
  ListChecks,
  LogOut,
  Maximize2,
  MoreHorizontal,
  MousePointer2,
  MousePointerSquareDashed,
  Move,
  PenTool,
  Plus,
  Minus,
  Redo2,
  RefreshCw,
  Send,
  Check,
  XCircle,
  AlertTriangle,
  BarChart3,
  FileSearch,
  Trash2,
  Undo2,
  Crosshair,
} from 'lucide-react';
import {
  imagesApi,
  polygonsApi,
  statsApi,
  tasksApi,
  versionsApi,
  USE_MOCK,
} from '../api/endpoints';
import {
  ALL_CLASS_IDS,
  CHANGE_TYPE_LABELS,
  LAND_COVER_CLASSES,
  LAND_COVER_MAP,
  TASK_STATUS_META,
  canEditTaskPolygons,
  canReviewTask,
  canSubmitTaskReview,
  canViewTaskPolygons,
} from '../constants/landCover';
import {
  ApiError,
  type BBox,
  type ClassId,
  type PolygonFeature,
} from '../types/api';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useUndoStore, type UndoOperation } from '../stores/undoStore';
import { useToastStore } from '../stores/toastStore';
import { useUiStore } from '../stores/uiStore';
import { BrandLogo } from '../components/BrandLogo';
import { ReviewIssuesPanel } from '../components/ReviewIssuesPanel';
import { ThemeLangControls } from '../components/ThemeLangControls';
import {
  BASEMAP_OPTIONS,
  GisMapCanvas,
  type BasemapId,
  type GeometryDraftCause,
  type MapCommandHandle,
  type MapToolMode,
} from '../components/map/GisMapCanvas';
import { MiniStatsChart } from '../components/map/MiniStatsChart';
import { NewPolygonDialog, ReviewActionDialog } from '../components/map/MapDialogs';
import { InputDialog } from '../components/ui/InputDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { PrecisionSlider } from '../components/map/PrecisionSlider';
import { formatImageResolution, geometryIntersectsBBox, countVertices } from '../utils/geo';

const DEFAULT_FALLBACK_BBOX: BBox = [120.0082, 30.3668, 120.0252, 30.3792];

/** 与后端 PolygonService.batch 的上限保持一致，超限请求会被 422 拒绝 */
const BATCH_MAX = 2000;
// 顶部操作条（h-12 = 48px）高度：弹窗让出这段，撤销/重做/提交审核保持可见可点。
const TOP_BAR_HEIGHT = 48;

function formatTimeShort(iso: string): string {
  return iso.slice(5, 16).replace('T', ' ');
}

export function MapEditorPage() {
  const { id: taskId = 't-2026-yuhang-01' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const pushToast = useToastStore((s) => s.push);
  const theme = useUiStore((s) => s.theme);
  const { t, statusLabel } = useI18n();

  const undoBucket = useUndoStore((s) => s.byTask[taskId]);
  const pushUndo = useUndoStore((s) => s.push);
  const popUndo = useUndoStore((s) => s.popUndo);
  const pushRedo = useUndoStore((s) => s.pushRedo);
  const popRedo = useUndoStore((s) => s.popRedo);
  const pushUndoAfterRedo = useUndoStore((s) => s.pushUndoAfterRedo);
  const remapPolygonId = useUndoStore((s) => s.remapPolygonId);

  const mapCmdRef = useRef<MapCommandHandle | null>(null);
  const devMenuRef = useRef<HTMLDivElement>(null);

  // Layout state (collapsible drawers for 1366×768 & narrow viewports)
  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 920 : true,
  );
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1120 : true,
  );
  const [rightTab, setRightTab] = useState<'attributes' | 'stats' | 'versions'>('attributes');
  const [devMenuOpen, setDevMenuOpen] = useState(false);

  // Map & GIS tool state (Satellite imagery as primary reference map)
  const [search] = useSearchParams();
  const [toolMode, setToolMode] = useState<MapToolMode>(() => search.get('tool') === 'draw' ? 'draw' : 'select');
  const [basemap, setBasemap] = useState<BasemapId>('satellite');
  const [showOrtho, setShowOrtho] = useState(false);
  const [orthoOpacity, setOrthoOpacity] = useState(0.65);
  const [vectorOpacity, setVectorOpacity] = useState(0.42);
  const [visibleClasses, setVisibleClasses] = useState<Set<ClassId>>(
    () => new Set(ALL_CLASS_IDS),
  );
  const [highlightLowConfidence, setHighlightLowConfidence] = useState(true);
  const [onlyManual, setOnlyManual] = useState(false);

  // Selection, hover & inspector draft state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredFeature, setHoveredFeature] = useState<PolygonFeature | null>(null);
  const [cursorLngLat, setCursorLngLat] = useState<[number, number] | null>(null);
  const [mapZoom, setMapZoom] = useState(16);
  const [viewportBBox, setViewportBBox] = useState<BBox | null>(null);
  const [statsScope, setStatsScope] = useState<'task' | 'bbox' | 'ids'>('task');

  // 编辑草稿：几何（顶点/平移）与类别都先落在本地，点「保存修改」时一次提交。
  // 这样一次编辑只生成一个版本、一条审计，版本历史里能读到"为什么改"。
  const [draftClassId, setDraftClassId] = useState<ClassId>(2);
  const [draftReason, setDraftReason] = useState('');
  const [draftGeometry, setDraftGeometry] = useState<Polygon | MultiPolygon | null>(null);
  const [draftGeometryCause, setDraftGeometryCause] = useState<GeometryDraftCause | null>(null);

  // Dialogs & conflict banner
  const [pendingDrawGeom, setPendingDrawGeom] = useState<Polygon | MultiPolygon | null>(null);
  const [reviewDialogMode, setReviewDialogMode] = useState<'submit' | 'approve' | 'reject' | null>(
    null,
  );
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  const [undoBusy, setUndoBusy] = useState(false);

  // 批量编辑：一次事务提交多个图斑，故用集合维护勾选；版本号单独存，
  // 是为了在 query 重新拉取完成前，后续写操作也能拿到刚推进的 base_version。
  const [version, setVersion] = useState<number | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchIds, setBatchIds] = useState<Set<string>>(() => new Set<string>());
  const [batchClassId, setBatchClassId] = useState<ClassId>(2);
  // 批量删除要填原因：用可聚焦的 Modal 替代 window.prompt（浏览器弹窗不可样式化、会拦截焦点、也会被安全策略挡）。
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  // 批量提交后保留一条"可撤销"记录：记住提交前的版本号，回退时以它为基准再生成新版本。
  // 只保留最近一次，因为连续批量之后"撤销到哪"已经说不清，宁可只退一步也别给错觉。
  const [lastBatch, setLastBatch] = useState<{
    action: 'classify' | 'delete';
    count: number;
    versionBefore: number;
    versionAfter: number;
  } | null>(null);
  // 缩得太远时只拉抽稀几何：2 米容差在 z<15 的屏幕上肉眼无差别，但能把传输量砍掉一个量级。
  const polygonSimplify = mapZoom < 15 ? 2 : 0;
  // 顶点编辑是"重"操作：Geoman 会为每个顶点生成一个可拖拽的 DOM 手柄，
  // AI 分割出的图斑常有几百到上万个顶点，一选中就全部建出来会把主线程拖死。
  // 所以默认只对 ≤400 顶点的图斑自动开启，超出的必须用户显式点"开启顶点编辑"。
  // 用 auto/on/off 三态，是为了让用户能对大图斑"强行开"、也能对小图斑"关掉"。
  const [vertexEditOverride, setVertexEditOverride] = useState<'auto' | 'on' | 'off'>('auto');



  // Close dev dropdown on outside click
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (devMenuRef.current && !devMenuRef.current.contains(e.target as Node)) {
        setDevMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Queries
  const taskQuery = useQuery({
    queryKey: ['task', taskId, user?.id],
    queryFn: () => tasksApi.get(taskId),
    enabled: Boolean(user),
  });

  const task = taskQuery.data ?? null;
  const viewAllowed = task ? canViewTaskPolygons(task) : false;
  const editAllowed = task ? canEditTaskPolygons(task, user) : false;
  const submitAllowed = task ? canSubmitTaskReview(task, user) : false;
  const reviewAllowed = task ? canReviewTask(task, user) : false;

  const imagesQuery = useQuery({
    queryKey: ['task-images', taskId, user?.id],
    queryFn: () => imagesApi.list(taskId),
    enabled: Boolean(task && user),
  });

  const polygonsQuery = useQuery({
    queryKey: ['task-polygons', taskId, user?.id, polygonSimplify],
    queryFn: () =>
      polygonsApi.list(taskId, polygonSimplify > 0 ? { simplify: polygonSimplify } : undefined),
    enabled: Boolean(viewAllowed && user),
  });

  const statsQuery = useQuery({
    queryKey: [
      'task-stats',
      taskId,
      user?.id,
      task?.current_version,
      statsScope,
      statsScope === 'bbox' ? viewportBBox : null,
      statsScope === 'ids' ? selectedId : null,
    ],
    queryFn: () =>
      statsApi.get(taskId, {
        bbox: statsScope === 'bbox' && viewportBBox ? viewportBBox : undefined,
        ids: statsScope === 'ids' && selectedId ? [selectedId] : undefined,
      }),
    enabled: Boolean(viewAllowed && user) && (statsScope !== 'ids' || Boolean(selectedId)),
  });

  const versionsQuery = useQuery({
    queryKey: ['task-versions', taskId, user?.id, task?.current_version],
    queryFn: () => versionsApi.list(taskId),
    enabled: Boolean(task && user),
  });

  // Load synthetic or blob preview URLs for images
  useEffect(() => {
    const items = imagesQuery.data?.items ?? [];
    if (items.length === 0) return;
    let cancelled = false;
    Promise.all(
      items.map(async (img) => {
        const url = await imagesApi.getPreviewUrl(img);
        return [img.id, url] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      let hasRealUploadedBlob = false;
      entries.forEach(([id, url]) => {
        next[id] = url;
        if (url.startsWith('blob:')) hasRealUploadedBlob = true;
      });
      setImagePreviews(next);
      if (hasRealUploadedBlob) {
        setShowOrtho(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imagesQuery.data]);

  const allFeatures = polygonsQuery.data?.features ?? [];
  const serverVersion = task?.current_version ?? polygonsQuery.data?.version ?? 0;
  // 服务端版本变化（手动刷新、他人提交）后同步到本地；写操作返回的版本可能更大，取大值防止回退
  const baseVersion = Math.max(serverVersion, version ?? 0);
  useEffect(() => {
    setVersion(serverVersion);
  }, [serverVersion]);

  // Derived filtered features for map display.
  // 视口裁剪很关键：调到 Z18 时只看得见十几块，但任务里有 159 块（甚至更多），
  // 全量渲染会让每次重建都创建上百个 SVG 图层，拖动和悬停明显掉帧。
  const filteredFeatures = useMemo(() => {
    return allFeatures.filter((f) => {
      if (!visibleClasses.has(f.properties.class_id)) return false;
      if (onlyManual && f.properties.source !== 'manual') return false;
      if (viewportBBox && !geometryIntersectsBBox(f.geometry, viewportBBox)) return false;
      return true;
    });
  }, [allFeatures, visibleClasses, onlyManual, viewportBBox]);

  const classFilteredCount = useMemo(
    () =>
      allFeatures.filter((f) => {
        if (!visibleClasses.has(f.properties.class_id)) return false;
        if (onlyManual && f.properties.source !== 'manual') return false;
        return true;
      }).length,
    [allFeatures, visibleClasses, onlyManual],
  );

  const classCounts = useMemo(() => {
    const map = new Map<ClassId, number>();
    ALL_CLASS_IDS.forEach((cid) => map.set(cid, 0));
    allFeatures.forEach((f) => {
      map.set(f.properties.class_id, (map.get(f.properties.class_id) ?? 0) + 1);
    });
    return map;
  }, [allFeatures]);

  const lowConfidenceFeatures = useMemo(
    () =>
      allFeatures.filter(
        (f) => f.properties.confidence !== null && f.properties.confidence < 0.5,
      ),
    [allFeatures],
  );

  const selectedFeature = useMemo(
    () => allFeatures.find((f) => f.id === selectedId) ?? null,
    [allFeatures, selectedId],
  );

  const selectedVertexCount = useMemo(
    () => (selectedFeature ? countVertices(selectedFeature.geometry) : 0),
    [selectedFeature],
  );

  const geometryDirty = draftGeometry !== null;
  const classDirty =
    !!selectedFeature && draftClassId !== selectedFeature.properties.class_id;
  const draftDirty = geometryDirty || classDirty;

  // 草稿一旦"变脏"，就把默认原因填进去：顶点/类别各自说清楚，两个都改就合成一句。
  // 用户仍然可以改；留空保存时也用这一句，保证版本审计里不会出现空原因。
  const draftSuggestion = useMemo(() => {
    if (!selectedFeature || !draftDirty) return '';
    const fromLabel = LAND_COVER_MAP[selectedFeature.properties.class_id].label;
    const toLabel = LAND_COVER_MAP[draftClassId].label;
    const parts: string[] = [];
    if (geometryDirty) {
      parts.push(draftGeometryCause === 'drag' ? '平移地块边界' : '修正地块顶点边界');
    }
    if (classDirty) parts.push(`类别 ${fromLabel} → ${toLabel}`);
    return parts.join('；');
  }, [selectedFeature, draftDirty, geometryDirty, classDirty, draftGeometryCause, draftClassId]);

  const prevDraftDirtyRef = useRef(false);
  useEffect(() => {
    // 只在"从干净变脏"的瞬间补默认原因；用户随后清空输入是自己要写，
    // 不能在这里一直回填，否则光标还没落下就被覆盖。
    if (draftDirty && !prevDraftDirtyRef.current && !draftReason.trim() && draftSuggestion) {
      setDraftReason(draftSuggestion);
    }
    prevDraftDirtyRef.current = draftDirty;
  }, [draftDirty, draftSuggestion, draftReason]);

  // 离开守卫：批量勾选、待确认的新多边形、审核弹窗、未保存的编辑草稿
  // 都是"还没落地"的状态。关标签/刷新走 beforeunload；站内跳转（导航栏、返回列表）
  // 在捕获阶段拦一次，否则用户勾了 50 个图斑、或改了边界没点保存，一页辛苦全没了。
  const hasPendingWork =
    (batchMode && batchIds.size > 0) ||
    Boolean(pendingDrawGeom) ||
    Boolean(reviewDialogMode) ||
    batchDeleteOpen ||
    draftDirty;

  useEffect(() => {
    if (!hasPendingWork) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasPendingWork]);

  useEffect(() => {
    if (!hasPendingWork) return;
    const onClickCapture = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest('a[href]');
      if (!anchor) return;
      const href = anchor.getAttribute('href') ?? '';
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      if (
        window.confirm(
          '还有未保存的修改、未确认的批量选择或正在编辑的图斑，离开后不会保留，确定离开？',
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [hasPendingWork]);

  // 切换选中图斑时回到默认策略：小图斑直接可编辑，大图斑先关着等用户确认。
  useEffect(() => {
    setVertexEditOverride('auto');
  }, [selectedId]);

  const vertexEditThreshold = 400;
  const vertexEditEnabled =
    !!selectedFeature &&
    (vertexEditOverride === 'on' ||
      (vertexEditOverride === 'auto' && selectedVertexCount <= vertexEditThreshold));

  // 带 ?perf=1 时在状态条上显示帧率和顶点数，用来验证"卡"到底是渲染还是网络。
  const perfEnabled = useMemo(
    () => new URLSearchParams(window.location.search).get('perf') === '1',
    [],
  );
  const [fps, setFps] = useState(0);
  useEffect(() => {
    if (!perfEnabled) return;
    let raf = 0;
    let last = performance.now();
    let frames = 0;
    const tick = (now: number) => {
      frames += 1;
      if (now - last >= 1000) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [perfEnabled]);

  // Sync inspector draft inputs when selected polygon changes
  useEffect(() => {
    if (selectedFeature) {
      setDraftClassId(selectedFeature.properties.class_id);
      setDraftReason('');
    }
    // 切换图斑等于换了一个编辑对象，上一张的几何草稿不能带过去
    setDraftGeometry(null);
    setDraftGeometryCause(null);
  }, [selectedFeature?.id, selectedFeature?.properties.class_id]);

  // Reset toolMode to select if permission drops (e.g. role switched or task approved)
  useEffect(() => {
    if (task && !editAllowed) {
      if (toolMode !== 'select') setToolMode('select');
      // 权限掉落后不允许继续批量提交，直接退出并丢弃选择
      if (batchMode) {
        setBatchMode(false);
        setBatchIds(new Set<string>());
      }
    }
  }, [task, editAllowed, toolMode, batchMode]);

  const invalidateTaskWorkspace = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['task', taskId] });
    queryClient.invalidateQueries({ queryKey: ['task-polygons', taskId] });
    queryClient.invalidateQueries({ queryKey: ['task-stats', taskId] });
    queryClient.invalidateQueries({ queryKey: ['task-versions', taskId] });
    queryClient.invalidateQueries({ queryKey: ['versions', taskId] });
    queryClient.invalidateQueries({ queryKey: ['polygons', taskId] });
    queryClient.invalidateQueries({ queryKey: ['stats', taskId] });
    queryClient.invalidateQueries({ queryKey: ['tasks'] });
  }, [queryClient, taskId]);

  const handleWriteError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setConflictMessage(err.message);
        pushToast('warning', '发生版本冲突（409 VERSION_CONFLICT）', err.message);
        return;
      }
      if (err instanceof ApiError) {
        pushToast('error', `操作失败（${err.code}）`, err.message);
      } else {
        pushToast('error', '写入失败，请重试');
      }
    },
    [pushToast],
  );

  // Mutations: Create / Update / Delete Polygon
  const createPolygonMutation = useMutation({
    mutationFn: (vars: {
      class_id: ClassId;
      geometry: Polygon | MultiPolygon;
      reason: string | null;
    }) =>
      polygonsApi.create(taskId, {
        base_version: baseVersion,
        class_id: vars.class_id,
        geometry: vars.geometry,
        reason: vars.reason,
      }),
    onSuccess: (res) => {
      setConflictMessage(null);
      setPendingDrawGeom(null);
      setSelectedId(res.feature.id);
      setRightTab('attributes');
      setToolMode('select');
      pushUndo(taskId, {
        type: 'create',
        label: `新增${LAND_COVER_MAP[res.feature.properties.class_id].label}地块`,
        after: {
          id: res.feature.id,
          class_id: res.feature.properties.class_id,
          geometry: res.feature.geometry,
          reason: res.feature.properties.reason,
        },
      });
      invalidateTaskWorkspace();
      pushToast(
        'success',
        `已新增地块并生成版本 v${res.version}`,
        `类别：${LAND_COVER_MAP[res.feature.properties.class_id].label} · 统计数据已同步重算`,
      );
    },
    onError: handleWriteError,
  });

  const updatePolygonMutation = useMutation({
    mutationFn: (vars: {
      before: PolygonFeature;
      class_id?: ClassId;
      geometry?: Polygon | MultiPolygon;
      reason: string | null;
      label: string;
    }) =>
      polygonsApi
        .update(vars.before.id, {
          base_version: baseVersion,
          class_id: vars.class_id,
          geometry: vars.geometry,
          reason: vars.reason,
        })
        .then((res) => ({ res, vars })),
    onSuccess: ({ res, vars }) => {
      setConflictMessage(null);
      setDraftReason('');
      // 保存成功后草稿清零：几何与类别都以服务端返回为准，避免"已保存还显示未保存"。
      setDraftGeometry(null);
      setDraftGeometryCause(null);
      setDraftClassId(res.feature.properties.class_id);
      pushUndo(taskId, {
        type: 'update',
        label: vars.label,
        before: {
          id: vars.before.id,
          class_id: vars.before.properties.class_id,
          geometry: vars.before.geometry,
          reason: vars.before.properties.reason,
        },
        after: {
          id: res.feature.id,
          class_id: res.feature.properties.class_id,
          geometry: res.feature.geometry,
          reason: res.feature.properties.reason,
        },
      });
      invalidateTaskWorkspace();
      pushToast('success', `已保存修正（v${res.version}）`, vars.label);
    },
    onError: (err) => {
      handleWriteError(err);
      // 保存失败（多为 409 版本冲突）：丢掉几何草稿、重新拉一次，
      // 让画布回到服务端的真实状态，避免"看起来改了其实没写进去"。
      setDraftGeometry(null);
      setDraftGeometryCause(null);
      queryClient.invalidateQueries({ queryKey: ['task-polygons', taskId] });
      queryClient.invalidateQueries({ queryKey: ['polygons', taskId] });
    },
  });

  const deletePolygonMutation = useMutation({
    mutationFn: (vars: { feature: PolygonFeature; reason: string | null }) =>
      polygonsApi.remove(vars.feature.id, baseVersion, vars.reason).then((res) => ({ res, vars })),
    onSuccess: ({ res, vars }) => {
      setConflictMessage(null);
      if (selectedId === res.deleted_id) {
        setSelectedId(null);
      }
      pushUndo(taskId, {
        type: 'delete',
        label: `删除${LAND_COVER_MAP[vars.feature.properties.class_id].label}地块`,
        before: {
          id: vars.feature.id,
          class_id: vars.feature.properties.class_id,
          geometry: vars.feature.geometry,
          reason: vars.feature.properties.reason,
        },
      });
      invalidateTaskWorkspace();
      pushToast('success', `已删除多边形（v${res.version}）`, '可通过 Ctrl+Z 反向请求恢复该地块');
    },
    onError: handleWriteError,
  });

  // 保存一次"修改"：几何（顶点/平移）与类别在同一个 PATCH 里提交，
  // 后端只升一个版本、只写一条审计，原因也只有一个。
  const saveDraft = () => {
    if (!selectedFeature || !draftDirty || updatePolygonMutation.isPending) return;
    const fromLabel = LAND_COVER_MAP[selectedFeature.properties.class_id].label;
    const toLabel = LAND_COVER_MAP[draftClassId].label;
    const parts: string[] = [];
    if (geometryDirty) {
      parts.push(draftGeometryCause === 'drag' ? '平移地块边界' : '修正地块顶点边界');
    }
    if (classDirty) parts.push(`类别 ${fromLabel} → ${toLabel}`);
    updatePolygonMutation.mutate({
      before: selectedFeature,
      class_id: classDirty ? draftClassId : undefined,
      geometry: draftGeometry ?? undefined,
      reason: draftReason.trim() || parts.join('；'),
      label: parts.join(' · '),
    });
  };

  // 放弃草稿：本地状态清空之外，必须重新拉一次几何——
  // 画布上的图形是 Leaflet 直接改过的，不清掉服务端数据不会自己复原。
  const discardDraft = useCallback(() => {
    setDraftGeometry(null);
    setDraftGeometryCause(null);
    setDraftReason('');
    if (selectedFeature) setDraftClassId(selectedFeature.properties.class_id);
    queryClient.invalidateQueries({ queryKey: ['task-polygons', taskId] });
    queryClient.invalidateQueries({ queryKey: ['polygons', taskId] });
  }, [selectedFeature, queryClient, taskId]);

  // 批量编辑：点选切换集合成员；退出时清空，避免下次进入残留上一次的选择
  const toggleBatchId = (featureId: string) => {
    setBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(featureId)) next.delete(featureId);
      else next.add(featureId);
      return next;
    });
  };

  const exitBatchMode = () => {
    setBatchMode(false);
    setBatchIds(new Set<string>());
  };

  const enterBatchMode = () => {
    // 草稿和批量是两条独立的写入路径：带着未保存的草稿进批量，
    // 批量提交后画布已被服务端数据刷新，草稿里的旧几何/旧类别再保存一次就会把批量结果覆盖掉。
    if (draftDirty) {
      discardDraft();
      pushToast('info', '已放弃未保存的修改', '批量编辑会整批写库，先放弃草稿避免覆盖批量结果');
    }
    // 绘制/擦除模式会和点选抢事件，进入批量时强制回到选择工具
    setToolMode('select');
    setSelectedId(null);
    setBatchIds(new Set<string>());
    setBatchMode(true);
    pushToast(
      'info',
      '已进入批量编辑',
      '点击图斑逐个勾选，再在顶部操作条选择"批量赋类"或"批量删除"；Esc 退出',
    );
  };

  const batchMutation = useMutation({
    mutationFn: (vars: {
      action: 'classify' | 'delete';
      classId?: ClassId;
      reason?: string | null;
    }) =>
      polygonsApi.batch(taskId, {
        base_version: baseVersion,
        action: vars.action,
        feature_ids: Array.from(batchIds),
        ...(vars.action === 'classify' && vars.classId !== undefined
          ? { class_id: vars.classId }
          : {}),
        ...(vars.action === 'delete' ? { reason: vars.reason ?? null } : {}),
      }),
    onSuccess: (res, vars) => {
      setConflictMessage(null);
      // 批量写库后服务端状态整体前移，本地草稿立即作废，否则后续「保存修改」会把旧值写回去
      setDraftGeometry(null);
      setDraftGeometryCause(null);
      setDraftReason('');
      setDraftClassId(selectedFeature?.properties.class_id ?? draftClassId);
      // 后端返回的版本立即成为后续单条/批量写操作的 base_version，不能等 query 刷新
      setLastBatch({
        action: vars.action,
        count: res.processed,
        versionBefore: baseVersion,
        versionAfter: res.version,
      });
      setVersion(res.version);
      setSelectedId(null);
      exitBatchMode();
      invalidateTaskWorkspace();
      const desc =
        vars.action === 'classify' && vars.classId !== undefined
          ? `已将 ${res.processed} 个图斑改为「${LAND_COVER_MAP[vars.classId].label}」（v${res.version}）`
          : `已删除 ${res.processed} 个图斑（v${res.version}）`;
      pushToast('success', vars.action === 'classify' ? '批量赋类完成' : '批量删除完成', desc);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        // 版本碰撞时刷新快照，但保留勾选，用户刷新后可直接重试
        pushToast('warning', '版本已变化，已刷新，请重试', err.message);
        setConflictMessage(err.message);
        invalidateTaskWorkspace();
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        pushToast('warning', '当前任务状态不允许批量编辑', err.message);
        return;
      }
      if (err instanceof ApiError && err.status === 422) {
        pushToast('error', '批量操作未通过校验', err.message);
        return;
      }
      handleWriteError(err);
    },
  });

  // 撤销上一步批量：用"回退到提交前版本"实现，而不是逆向构造一条批量请求——
  // 删除掉的图斑用接口重建会换掉 feature_id，历史与审核意见就对不上了。
  const undoBatchMutation = useMutation({
    mutationFn: (batch: { action: 'classify' | 'delete'; versionBefore: number; versionAfter: number }) =>
      versionsApi.restore(
        taskId,
        batch.versionBefore,
        `撤销批量${batch.action === 'classify' ? '赋类' : '删除'}`,
        batch.versionAfter,
      ),
    onSuccess: (res, batch) => {
      setVersion(res.version);
      setLastBatch(null);
      setSelectedId(null);
      invalidateTaskWorkspace();
      pushToast('success', '已撤销本次批量', `图斑已回到 v${batch.versionBefore} 的状态（新版本 v${res.version}）`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        pushToast('warning', '版本已变化，撤销未执行', '已有其他改动写入，请从版本记录里选择要回退的版本');
        invalidateTaskWorkspace();
        return;
      }
      handleWriteError(err);
    },
  });

  const submitBatchClassify = () => {
    if (batchIds.size === 0) {
      pushToast('info', '请先在地图上点选图斑');
      return;
    }
    if (batchIds.size > BATCH_MAX) {
      pushToast(
        'warning',
        `一次最多处理 ${BATCH_MAX} 个图斑`,
        `当前已选 ${batchIds.size} 个，请先取消部分选择`,
      );
      return;
    }
    batchMutation.mutate({ action: 'classify', classId: batchClassId });
  };

  const submitBatchDelete = () => {
    if (batchIds.size === 0) {
      pushToast('info', '请先在地图上点选图斑');
      return;
    }
    if (batchIds.size > BATCH_MAX) {
      pushToast(
        'warning',
        `一次最多处理 ${BATCH_MAX} 个图斑`,
        `当前已选 ${batchIds.size} 个，请先取消部分选择`,
      );
      return;
    }
    // 删除原因随版本记录留痕，交由统一弹窗收集；用户取消则什么都不发生。
    setBatchDeleteOpen(true);
  };

  const confirmBatchDelete = (reason: string) => {
    batchMutation.mutate(
      { action: 'delete', reason: reason || null },
      { onSettled: () => setBatchDeleteOpen(false) },
    );
  };

  // Review / Submit mutations
  const reviewWorkflowMutation = useMutation({
    mutationFn: (vars: { mode: 'submit' | 'approve' | 'reject'; comment: string | null }) => {
      if (vars.mode === 'submit') {
        return tasksApi.submit(taskId, vars.comment);
      }
      return tasksApi.review(taskId, { action: vars.mode, comment: vars.comment });
    },
    onSuccess: (updated, vars) => {
      setReviewDialogMode(null);
      invalidateTaskWorkspace();
      if (vars.mode === 'submit') {
        pushToast('success', '已提交审核', `版本号保持 v${updated.current_version}，已写入审计记录`);
      } else if (vars.mode === 'approve') {
        pushToast('success', '审核已通过，任务状态变更为“已完成”', '地图已自动切换为只读归档模式');
      } else {
        pushToast('warning', '已驳回调查成果', '任务保持“待审核”状态，驳回意见已写入记录');
      }
    },
    onError: handleWriteError,
  });

  // Undo & Redo via reverse API requests (produces new version per AGENTS.md §4 #5)
  const executeUndo = useCallback(async () => {
    if (!editAllowed || undoBusy) return;
    const op = popUndo(taskId);
    if (!op) return;
    setUndoBusy(true);
    try {
      let nextVersion = baseVersion;
      let redoOp: UndoOperation = op;

      if (op.type === 'create') {
        const res = await polygonsApi.remove(op.after.id, baseVersion, `撤销：${op.label}`);
        nextVersion = res.version;
        if (selectedId === op.after.id) setSelectedId(null);
      } else if (op.type === 'delete') {
        const res = await polygonsApi.create(taskId, {
          base_version: baseVersion,
          class_id: op.before.class_id,
          geometry: op.before.geometry,
          reason: `撤销：${op.label}`,
        });
        nextVersion = res.version;
        // Remap future/past IDs if POST assigned a new UUID
        remapPolygonId(taskId, op.before.id, res.feature.id);
        redoOp = {
          ...op,
          before: { ...op.before, id: res.feature.id },
        };
        setSelectedId(res.feature.id);
      } else if (op.type === 'update') {
        const res = await polygonsApi.update(op.before.id, {
          base_version: baseVersion,
          class_id: op.before.class_id,
          geometry: op.before.geometry,
          reason: `撤销：${op.label}`,
        });
        nextVersion = res.version;
        setSelectedId(res.feature.id);
      }

      pushRedo(taskId, redoOp);
      setConflictMessage(null);
      invalidateTaskWorkspace();
      pushToast('info', `已撤销（生成新版本 v${nextVersion}）`, op.label);
    } catch (err) {
      // Restore op back to undo stack on failure
      pushUndoAfterRedo(taskId, op);
      handleWriteError(err);
    } finally {
      setUndoBusy(false);
    }
  }, [
    editAllowed,
    undoBusy,
    popUndo,
    taskId,
    baseVersion,
    selectedId,
    remapPolygonId,
    pushRedo,
    invalidateTaskWorkspace,
    pushToast,
    pushUndoAfterRedo,
    handleWriteError,
  ]);

  const executeRedo = useCallback(async () => {
    if (!editAllowed || undoBusy) return;
    const op = popRedo(taskId);
    if (!op) return;
    setUndoBusy(true);
    try {
      let nextVersion = baseVersion;
      let undoOp: UndoOperation = op;

      if (op.type === 'create') {
        const res = await polygonsApi.create(taskId, {
          base_version: baseVersion,
          class_id: op.after.class_id,
          geometry: op.after.geometry,
          reason: `重做：${op.label}`,
        });
        nextVersion = res.version;
        remapPolygonId(taskId, op.after.id, res.feature.id);
        undoOp = {
          ...op,
          after: { ...op.after, id: res.feature.id },
        };
        setSelectedId(res.feature.id);
      } else if (op.type === 'delete') {
        const res = await polygonsApi.remove(op.before.id, baseVersion, `重做：${op.label}`);
        nextVersion = res.version;
        if (selectedId === op.before.id) setSelectedId(null);
      } else if (op.type === 'update') {
        const res = await polygonsApi.update(op.after.id, {
          base_version: baseVersion,
          class_id: op.after.class_id,
          geometry: op.after.geometry,
          reason: `重做：${op.label}`,
        });
        nextVersion = res.version;
        setSelectedId(res.feature.id);
      }

      pushUndoAfterRedo(taskId, undoOp);
      setConflictMessage(null);
      invalidateTaskWorkspace();
      pushToast('info', `已重做（生成新版本 v${nextVersion}）`, op.label);
    } catch (err) {
      pushRedo(taskId, op);
      handleWriteError(err);
    } finally {
      setUndoBusy(false);
    }
  }, [
    editAllowed,
    undoBusy,
    popRedo,
    taskId,
    baseVersion,
    selectedId,
    remapPolygonId,
    pushUndoAfterRedo,
    invalidateTaskWorkspace,
    pushToast,
    pushRedo,
    handleWriteError,
  ]);

  // Keyboard shortcuts strictly matching 课设说明 F6: B / E / S / M / Esc / Ctrl+Z / Ctrl+Y
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        // 草稿优先：Ctrl+Z 先撤掉本地未保存的几何/类别改动，
        // 而不是把上一条已提交的版本回退掉（那样会额外生成一个版本）。
        if (draftDirty) {
          discardDraft();
          pushToast('info', '已放弃未保存的修改', '画布已恢复到服务端版本，未生成新版本');
          return;
        }
        if (e.shiftKey) {
          executeRedo();
        } else {
          executeUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        executeRedo();
        return;
      }

      if (e.key === 'Escape') {
        mapCmdRef.current?.cancelActiveDraw();
        setPendingDrawGeom(null);
        setToolMode('select');
        // 批量模式优先退出，否则 Esc 之后仍然点选不到单选
        if (batchMode) {
          setBatchMode(false);
          setBatchIds(new Set<string>());
        }
        return;
      }

      if (!editAllowed) return;
      // 批量模式只允许点选，切到绘制/擦除会绕过勾选直接改数据
      if (batchMode) return;
      const lower = e.key.toLowerCase();
      if (lower === 's') setToolMode('select');
      else if (lower === 'b') setToolMode('draw');
      else if (lower === 'm') setToolMode('move');
      else if (lower === 'e') setToolMode('erase');
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editAllowed, executeUndo, executeRedo, batchMode, draftDirty, discardDraft, pushToast]);

  const toggleClassVisibility = (cid: ClassId) => {
    setVisibleClasses((prev) => {
      const next = new Set(prev);
      if (next.has(cid)) next.delete(cid);
      else next.add(cid);
      return next;
    });
  };

  const soloClass = (cid: ClassId) => {
    setVisibleClasses((prev) => {
      if (prev.size === 1 && prev.has(cid)) {
        return new Set(ALL_CLASS_IDS);
      }
      return new Set([cid]);
    });
  };

  const handleSimulateConflict = () => {
    setDevMenuOpen(false);
    const bumped = polygonsApi.simulateExternalConflict(taskId);
    pushToast(
      'warning',
      `已模拟协作者后台更新至 v${bumped}`,
      `当前界面仍停留在 v${baseVersion}；你接下来的任意多边形修改都将收到 409 VERSION_CONFLICT 拦截`,
    );
  };

  const undoCount = undoBucket?.past.length ?? 0;
  const redoCount = undoBucket?.future.length ?? 0;

  if (taskQuery.isLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-subtle text-sm text-ink-2">
        正在加载测区影像与矢量工作台...
      </div>
    );
  }

  if (taskQuery.isError || !task) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-subtle p-6">
        <div className="bg-surface border border-line rounded-md p-6 max-w-md w-full">
          <div className="text-base font-semibold text-ink">无法打开地图编辑工作台</div>
          <p className="text-xs text-ink-3 mt-2 leading-relaxed">
            {(taskQuery.error as Error)?.message ?? '任务不存在，或当前角色无权查看该任务（404）'}
          </p>
          <Link
            to="/tasks"
            className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-on-accent bg-accent rounded"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回调查任务列表</span>
          </Link>
        </div>
      </div>
    );
  }

  const statusMeta = TASK_STATUS_META[task.status];
  const mapBBox = task.bbox ?? DEFAULT_FALLBACK_BBOX;

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-subtle">
      {/* Compact Precision Top Command Bar (48px) */}
      <header className="h-12 bg-surface border-b border-line px-3 lg:px-4 flex items-center justify-between gap-3 shrink-0 z-30">
        {/* Left: Brand Mark + Back + Task Identity + Status + Version */}
        <div className="flex items-center gap-2.5 min-w-0">
          <Link to="/tasks" className="inline-flex items-center shrink-0" title="LAI-LCS">
            <BrandLogo size="sm" showText={false} tone={theme === 'dark' ? 'dark' : 'light'} />
          </Link>

          <Link
            to="/tasks"
            className="inline-flex items-center gap-1 px-2 h-7 text-xs font-medium text-ink-2 hover:text-ink hover:bg-raised rounded transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t('back_to_tasks')}</span>
          </Link>

          <span className="h-4 w-px bg-line shrink-0" aria-hidden="true" />

          <h1 className="text-[13.5px] font-semibold text-ink truncate max-w-[200px] md:max-w-[300px] lg:max-w-[440px]">
            {task.name}
          </h1>

          <span className="text-xs font-medium text-ink-2 whitespace-nowrap shrink-0">
            {statusLabel(task.status)}
          </span>

          <span className="text-ink-3 shrink-0" aria-hidden="true">
            ·
          </span>

          <span className="font-mono-tabular text-xs font-semibold text-ink whitespace-nowrap shrink-0">
            v{task.current_version}
          </span>

          {!editAllowed && (
            <span className="hidden xl:inline text-[11px] text-ink-3 whitespace-nowrap shrink-0">
              {reviewAllowed ? '审阅只读' : '只读'}
            </span>
          )}
        </div>

        {/* Right: Theme/Lang + Undo/Redo + Workflow Actions + Quiet Overflow Menu */}
        <div className="flex items-center gap-2 shrink-0">
          <ThemeLangControls compact />

          {editAllowed && (
            <div className="flex items-center h-7 border border-line-strong rounded bg-surface overflow-hidden">
              <button
                type="button"
                disabled={undoCount === 0 || undoBusy}
                onClick={executeUndo}
                title={`${t('undo')}（回退到上一版本，会生成新版本） (Ctrl+Z)`}
                className="h-full inline-flex items-center gap-1 px-2.5 text-xs text-ink-2 hover:bg-raised disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
              >
                <Undo2Icon />
                <span className="hidden lg:inline">{t('undo')}</span>
                <span className="font-mono-tabular text-[11px] text-ink-3">{undoCount}</span>
              </button>
              <span className="w-px h-3.5 bg-line" aria-hidden="true" />
              <button
                type="button"
                disabled={redoCount === 0 || undoBusy}
                onClick={executeRedo}
                title={`${t('redo')} (Ctrl+Y)`}
                className="h-full inline-flex items-center gap-1 px-2.5 text-xs text-ink-2 hover:bg-raised disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">{t('redo')}</span>
                <span className="font-mono-tabular text-[11px] text-ink-3">{redoCount}</span>
              </button>
            </div>
          )}

          {editAllowed && (
            <button
              type="button"
              onClick={() => (batchMode ? exitBatchMode() : enterBatchMode())}
              aria-pressed={batchMode}
              title={
                batchMode
                  ? '退出批量编辑（Esc）'
                  : '批量编辑：点选多个图斑后统一赋类或批量删除'
              }
              className={`inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                batchMode
                  ? 'text-on-accent bg-accent border-accent hover:bg-accent-hover'
                  : 'text-ink-2 bg-surface border-line-strong hover:bg-raised'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>{batchMode ? `批量编辑中 · ${batchIds.size}` : '批量编辑'}</span>
            </button>
          )}

          {submitAllowed && (
            <button
              type="button"
              onClick={() => setReviewDialogMode('submit')}
              className="inline-flex items-center gap-1 h-7 px-3 text-xs font-medium text-on-accent bg-accent hover:bg-accent-hover rounded transition-colors whitespace-nowrap cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{t('submit_review')}</span>
            </button>
          )}

          {reviewAllowed && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setReviewDialogMode('reject')}
                className="inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium text-danger bg-surface hover:bg-danger-soft border border-danger/30 rounded transition-colors whitespace-nowrap cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>{t('reject')}</span>
              </button>
              <button
                type="button"
                onClick={() => setReviewDialogMode('approve')}
                className="inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium text-on-accent bg-success hover:bg-success/90 rounded transition-colors whitespace-nowrap cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{t('approve')}</span>
              </button>
            </div>
          )}

          {/* Subtle overflow menu (Mock 409 conflict test & sign out) */}
          <div className="relative" ref={devMenuRef}>
            <button
              type="button"
              onClick={() => setDevMenuOpen((v) => !v)}
              className="h-7 w-7 inline-flex items-center justify-center text-ink-2 hover:text-ink hover:bg-raised border border-line rounded cursor-pointer"
              title="更多操作"
              aria-label="更多操作"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {devMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-52 bg-surface border border-line rounded shadow-lg py-1 z-[1100] text-xs">
                {user && (
                  <div className="px-3 py-2 border-b border-line text-ink-3">
                    当前用户：<span className="text-ink font-medium">{user.display_name ?? user.username}</span>
                  </div>
                )}
                {USE_MOCK && editAllowed && (
                  <button
                    type="button"
                    onClick={handleSimulateConflict}
                    className="w-full text-left px-3 py-2 text-ink-2 hover:bg-raised cursor-pointer"
                  >
                    模拟并发版本冲突 (409)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDevMenuOpen(false);
                    logout();
                    queryClient.clear();
                    navigate('/login', { replace: true });
                  }}
                  className="w-full text-left px-3 py-2 text-ink-2 hover:bg-raised flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出并返回登录页</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 409 VERSION_CONFLICT Recovery Banner */}
      {conflictMessage && (
        <div className="bg-warning-soft border-b border-warning/40 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-warning shrink-0 z-20">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
            <span>
              <strong>409 版本冲突：</strong>
              {conflictMessage}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setConflictMessage(null);
              invalidateTaskWorkspace();
              pushToast('info', '已拉取最新任务版本与多边形快照');
            }}
            className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-warning bg-surface border border-warning/40 hover:bg-warning-soft rounded cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>刷新至最新版本</span>
          </button>
        </div>
      )}

      {/* Main 3-Column GIS Workstation */}
      <div className="flex-1 flex min-h-0 relative">
        {/* LEFT PANEL: Basemap, Orthoimage & 7-Class Layer Manager */}
        <aside
          className={`${
            leftOpen ? 'w-[264px]' : 'w-0'
          } transition-[width] duration-150 bg-surface border-r border-line flex flex-col overflow-hidden shrink-0 z-20`}
        >
          <div className="w-[264px] h-full flex flex-col">
            <div className="px-3.5 py-2.5 border-b border-line flex items-center justify-between shrink-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Layers className="w-3.5 h-3.5 text-accent-ink" />
                <span>{t('layers_panel')}</span>
              </div>
              <button
                type="button"
                onClick={() => setLeftOpen(false)}
                className="p-1 text-ink-3 hover:text-ink cursor-pointer"
                title="折叠左侧图层栏"
                aria-label="折叠左侧图层栏"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto gis-scroll divide-y divide-line text-xs">
              {/* Section 1: Basemap & Orthoimage */}
              <section className="p-3.5 space-y-3">
                <div>
                  <label
                    htmlFor="basemap-select"
                    className="block text-[11px] font-medium text-ink-3 mb-1"
                  >
                    参考底图
                  </label>
                  <select
                    id="basemap-select"
                    value={basemap}
                    onChange={(e) => setBasemap(e.target.value as BasemapId)}
                    className="w-full h-8 px-2.5 text-xs leading-normal bg-subtle border border-line-strong rounded focus:outline-none focus:border-accent cursor-pointer"
                  >
                    {BASEMAP_OPTIONS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Orthoimage overlay control */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-1.5 font-medium text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showOrtho}
                        onChange={(e) => setShowOrtho(e.target.checked)}
                        className="accent-[var(--gis-accent)]"
                      />
                      <span>航拍正射影像</span>
                    </label>
                    <span className="font-mono-tabular text-[11px] text-ink-3">
                      {Math.round(orthoOpacity * 100)}%
                    </span>
                  </div>
                  <PrecisionSlider
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={!showOrtho}
                    value={orthoOpacity}
                    onChange={setOrthoOpacity}
                    label="航拍正射影像透明度"
                  />
                  {imagesQuery.data?.items[0] && (
                    <div className="text-[10.5px] font-mono-tabular text-ink-3 leading-relaxed">
                      {imagesQuery.data.items[0].crs} · {formatImageResolution(imagesQuery.data.items[0].resolution_m)}
                      · {imagesQuery.data.items[0].width}×{imagesQuery.data.items[0].height}
                      {USE_MOCK ? ' · 演示正射图' : ''}
                    </div>
                  )}
                </div>

                {/* Vector fill opacity */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-ink-2">分类多边形填充透明度</span>
                    <span className="font-mono-tabular text-[11px] text-ink-3">
                      {Math.round(vectorOpacity * 100)}%
                    </span>
                  </div>
                  <PrecisionSlider
                    min={0.1}
                    max={0.85}
                    step={0.05}
                    value={vectorOpacity}
                    onChange={setVectorOpacity}
                    label="分类多边形填充透明度"
                  />
                </div>
              </section>

              {/* Section 2: 7 Land Cover Layers (strictly class_id 1..7) */}
              <section className="p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-medium text-ink-3">
                    7 类地表覆盖图层（1..7）
                  </span>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setVisibleClasses(new Set(ALL_CLASS_IDS))}
                      className="text-accent-ink hover:underline cursor-pointer"
                    >
                      全显
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleClasses(new Set())}
                      className="text-ink-3 hover:text-ink cursor-pointer"
                    >
                      全隐
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  {LAND_COVER_CLASSES.map((cls) => {
                    const visible = visibleClasses.has(cls.class_id);
                    const count = classCounts.get(cls.class_id) ?? 0;
                    return (
                      <div
                        key={cls.class_id}
                        className={`flex items-center justify-between px-2 py-1.5 rounded transition-colors ${
                          visible ? 'hover:bg-raised' : 'opacity-50 hover:bg-raised'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleClassVisibility(cls.class_id)}
                          className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                        >
                          {visible ? (
                            <Eye className="w-3.5 h-3.5 text-ink-2 shrink-0" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-ink-3 shrink-0" />
                          )}
                          <span
                            className="w-3 h-3 rounded-[2px] shrink-0 border"
                            style={{ backgroundColor: cls.color, borderColor: cls.borderColor }}
                          />
                          <span className="text-ink truncate">{cls.label}</span>
                          <span className="font-mono-tabular text-[10.5px] text-ink-3">
                            {cls.class_id}
                          </span>
                        </button>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono-tabular text-[11px] text-ink-2 w-5 text-right">
                            {count}
                          </span>
                          <button
                            type="button"
                            onClick={() => soloClass(cls.class_id)}
                            className="text-[10.5px] text-ink-3 hover:text-accent-ink px-1 cursor-pointer"
                            title={`仅看${cls.label}（再点恢复全部）`}
                          >
                            仅看
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Section 3: QA & Low-Confidence Review Queue */}
              <section className="p-3.5 space-y-2.5">
                <div className="text-[11px] font-medium text-ink-3">质检与人工复核筛选</div>

                <label className="flex items-center justify-between cursor-pointer">
                  <span className="flex items-center gap-1.5 text-ink">
                    <input
                      type="checkbox"
                      checked={highlightLowConfidence}
                      onChange={(e) => setHighlightLowConfidence(e.target.checked)}
                      className="accent-danger"
                    />
                    <span>标红低置信度 (&lt;0.50)</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-danger font-medium">
                    {lowConfidenceFeatures.length} 处
                  </span>
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span className="flex items-center gap-1.5 text-ink">
                    <input
                      type="checkbox"
                      checked={onlyManual}
                      onChange={(e) => setOnlyManual(e.target.checked)}
                      className="accent-[var(--gis-accent)]"
                    />
                    <span>仅显示人工修正地块</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-ink-2">
                    {allFeatures.filter((f) => f.properties.source === 'manual').length} 处
                  </span>
                </label>

                {lowConfidenceFeatures.length > 0 && (
                  <div className="pt-1.5 space-y-1">
                    <div className="text-[11px] text-danger font-medium">
                      待复核低置信度地块（点击定位）
                    </div>
                    {lowConfidenceFeatures.map((lf) => {
                      const cls = LAND_COVER_MAP[lf.properties.class_id];
                      return (
                        <button
                          key={lf.id}
                          type="button"
                          onClick={() => {
                            setSelectedId(lf.id);
                            setRightOpen(true);
                            setRightTab('attributes');
                            mapCmdRef.current?.focusPolygon(lf);
                          }}
                          className={`w-full text-left px-2.5 py-1.5 rounded border text-[11.5px] flex items-center justify-between transition-colors cursor-pointer ${
                            selectedId === lf.id
                              ? 'border-danger/30 bg-danger-soft text-danger'
                              : 'border-line bg-subtle hover:border-danger/30 text-ink-2'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <Crosshair className="w-3 h-3 text-danger shrink-0" />
                            <span>{cls.label}</span>
                            <span className="font-mono-tabular text-[10.5px] text-ink-3 truncate">
                              {lf.id}
                            </span>
                          </span>
                          <span className="font-mono-tabular text-danger font-medium shrink-0">
                            {((lf.properties.confidence ?? 0) * 100).toFixed(0)}%
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Section 4: 图斑级审核问题（[扩展] 契约 §4.10） */}
              <section className="p-3.5 space-y-2.5 border-t border-line">
                <div className="text-[11px] font-medium text-ink-3">审核问题整改</div>
                <ReviewIssuesPanel
                  taskId={taskId}
                  mode="edit"
                  selectedFeature={selectedFeature}
                  cursorLngLat={cursorLngLat}
                  onLocate={(issue) => {
                    const target = issue.feature_id
                      ? allFeatures.find((f) => f.id === issue.feature_id)
                      : null;
                    if (target) {
                      setSelectedId(target.id);
                      mapCmdRef.current?.focusPolygon(target);
                    } else {
                      mapCmdRef.current?.focusPoint(issue.point[0], issue.point[1]);
                    }
                  }}
                />
              </section>
            </div>
          </div>
        </aside>

        {/* CENTER MAP VIEWPORT */}
        <div className="flex-1 relative min-w-0 h-full">
          {/* Collapse toggles when drawers are hidden */}
          {!leftOpen && (
            <button
              type="button"
              onClick={() => setLeftOpen(true)}
              className="absolute top-3 left-3 z-[600] bg-surface border border-line shadow-sm rounded p-2 text-ink-2 hover:text-ink cursor-pointer"
              title="展开图层栏"
              aria-label="展开图层栏"
            >
              <Layers className="w-4 h-4" />
            </button>
          )}

          {!rightOpen && (
            <button
              type="button"
              onClick={() => setRightOpen(true)}
              className="absolute top-3 right-3 z-[600] bg-surface border border-line shadow-sm rounded p-2 text-ink-2 hover:text-ink cursor-pointer"
              title="展开属性与统计栏"
              aria-label="展开属性与统计栏"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}

          {/* Floating Left Vertical GIS Editing Tool Strip */}
          <div
            className={`absolute ${
              leftOpen ? 'top-3 left-3' : 'top-14 left-3'
            } z-[600] flex flex-col gap-2`}
          >
            {/* Primary Edit Tools (F6: S/B/M/E — shown only when editing is permitted) */}
            {editAllowed && (
              <div className="bg-surface border border-line rounded-md shadow-sm p-1 flex flex-col gap-1">
                {(
                  [
                    {
                      id: 'select' as const,
                      label: '选择与顶点编辑',
                      shortcut: 'S',
                      Icon: MousePointer2,
                    },
                    {
                      id: 'draw' as const,
                      label: '画笔新增多边形',
                      shortcut: 'B',
                      Icon: PenTool,
                    },
                    {
                      id: 'move' as const,
                      label: '平移多边形',
                      shortcut: 'M',
                      Icon: Move,
                    },
                    {
                      id: 'erase' as const,
                      label: '橡皮删除多边形',
                      shortcut: 'E',
                      Icon: Eraser,
                    },
                  ] as const
                ).map(({ id, label, shortcut, Icon }) => {
                  const active = toolMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        // 切到绘制/擦除后地图点击不再触发勾选，先退出批量模式避免误改数据
                        if (batchMode) exitBatchMode();
                        setToolMode(id);
                      }}
                      title={`${label}（快捷键 ${shortcut}）`}
                      className={`w-9 h-9 rounded flex flex-col items-center justify-center transition-colors relative cursor-pointer ${
                        active
                          ? 'bg-accent text-on-accent'
                          : 'text-ink-2 hover:bg-raised hover:text-ink'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span
                        className={`text-[9px] font-mono-tabular leading-none mt-0.5 ${
                          active ? 'text-on-accent/85' : 'text-ink-3'
                        }`}
                      >
                        {shortcut}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* 批量编辑开关：点选多个图斑后一次性提交 */}
            {editAllowed && (
              <div className="bg-surface border border-line rounded-md shadow-sm p-1">
                <button
                  type="button"
                  onClick={() => (batchMode ? exitBatchMode() : enterBatchMode())}
                  title={
                    batchMode
                      ? '退出批量编辑（Esc）'
                      : '批量编辑：点选多个图斑后统一赋类或删除'
                  }
                  aria-pressed={batchMode}
                  className={`w-9 h-9 rounded flex flex-col items-center justify-center transition-colors cursor-pointer ${
                    batchMode
                      ? 'bg-accent text-on-accent'
                      : 'text-ink-2 hover:bg-raised hover:text-ink'
                  }`}
                >
                  <ListChecks className="w-4 h-4" />
                  <span
                    className={`text-[9px] leading-none mt-0.5 ${
                      batchMode ? 'text-on-accent/85' : 'text-ink-3'
                    }`}
                  >
                    批量
                  </span>
                </button>
              </div>
            )}

            {/* Viewport Zoom & Extent Controls */}
            <div className="bg-surface border border-line rounded-md shadow-sm p-1 flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => mapCmdRef.current?.zoomIn()}
                className="w-9 h-8 rounded flex items-center justify-center text-ink-2 hover:bg-raised cursor-pointer"
                title="放大"
                aria-label="放大地图"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => mapCmdRef.current?.zoomOut()}
                className="w-9 h-8 rounded flex items-center justify-center text-ink-2 hover:bg-raised cursor-pointer"
                title="缩小"
                aria-label="缩小地图"
              >
                <Minus className="w-4 h-4" />
              </button>
              <div className="h-px bg-subtle my-0.5" />
              <button
                type="button"
                onClick={() => mapCmdRef.current?.fitTaskBounds()}
                className="w-9 h-8 rounded flex items-center justify-center text-ink-2 hover:bg-raised cursor-pointer"
                title="缩放至测区全幅范围"
                aria-label="缩放至测区全幅范围"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Top-Center Contextual Tool Instruction Bar */}
          {editAllowed && !batchMode && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[600] pointer-events-none max-w-[calc(100%-116px)]">
              <div className="bg-surface/95 border border-line shadow-sm rounded px-3 py-1.5 text-[11.5px] text-ink-2 whitespace-nowrap">
                {toolMode === 'select' &&
                  (selectedFeature
                    ? '顶点编辑：拖拽白色节点调整轮廓，点击边中点新增节点'
                    : '选择模式 (S)：点击地块查看属性与编辑顶点')}
                {toolMode === 'draw' &&
                  '画笔模式 (B)：左键依次落点，双击或点击起点闭合'}
                {toolMode === 'move' &&
                  '移动模式 (M)：按住多边形拖拽平移，松开保存新版本'}
                {toolMode === 'erase' &&
                  '橡皮模式 (E)：点击高亮地块删除（支持 Ctrl+Z 撤销）'}
              </div>
            </div>
          )}

          {/* 批量操作条：勾选与提交集中在这里，不与单选属性面板抢焦点 */}
          {editAllowed && batchMode && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[600] max-w-[calc(100%-116px)]">
              <div className="bg-surface/95 border border-accent/40 shadow-sm rounded px-3 py-2 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-2">
                <span className="font-medium">
                  已选{' '}
                  <span className="font-mono-tabular text-accent-ink">{batchIds.size}</span> 个图斑
                </span>
                {batchIds.size > BATCH_MAX && (
                  <span className="text-danger">
                    超出单次上限 {BATCH_MAX} 个，请取消部分选择
                  </span>
                )}
                <span className="w-px h-4 bg-line" />
                <label className="flex items-center gap-1">
                  改为
                  <select
                    value={batchClassId}
                    onChange={(e) => {
                      // 下拉值来自 LAND_COVER_CLASSES 本身，回查拿到带类型的 ClassId，避免裸断言
                      const next = LAND_COVER_CLASSES.find(
                        (c) => String(c.class_id) === e.target.value,
                      );
                      if (next) setBatchClassId(next.class_id);
                    }}
                    disabled={batchMutation.isPending}
                    className="h-6 rounded border border-line-strong bg-surface px-1 text-[11.5px]"
                    aria-label="批量目标类目"
                  >
                    {LAND_COVER_CLASSES.filter((c) => c.class_id !== 1).map((c) => (
                      <option key={c.class_id} value={c.class_id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={submitBatchClassify}
                  disabled={
                    batchMutation.isPending || batchIds.size === 0 || batchIds.size > BATCH_MAX
                  }
                  className="h-6 px-2 rounded bg-accent text-on-accent disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {batchMutation.isPending ? '提交中…' : '批量赋类'}
                </button>
                <button
                  type="button"
                  onClick={submitBatchDelete}
                  disabled={
                    batchMutation.isPending || batchIds.size === 0 || batchIds.size > BATCH_MAX
                  }
                  className="h-6 px-2 rounded border border-danger/40 text-danger hover:bg-danger-soft disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  批量删除
                </button>
                <button
                  type="button"
                  onClick={exitBatchMode}
                  className="h-6 px-2 rounded border border-line-strong hover:bg-raised cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {/* 批量提交后的撤销条：只显示最近一次，且提示"回退会生成新版本" */}
          {editAllowed && !batchMode && lastBatch && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[600] max-w-[calc(100%-116px)]">
              <div className="bg-surface/95 border border-accent/40 shadow-sm rounded px-3 py-1.5 flex items-center gap-2 text-[11.5px] text-ink-2">
                <span>
                  刚{lastBatch.action === 'classify' ? '批量赋类' : '批量删除'}{' '}
                  <span className="font-mono-tabular">{lastBatch.count}</span> 个图斑（v
                  {lastBatch.versionAfter}）
                </span>
                <button
                  type="button"
                  onClick={() => undoBatchMutation.mutate(lastBatch)}
                  disabled={undoBatchMutation.isPending}
                  className="h-6 px-2 rounded border border-accent/40 text-accent-ink hover:bg-raised disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer inline-flex items-center gap-1"
                >
                  <Undo2 className="w-3 h-3" />
                  {undoBatchMutation.isPending ? '撤销中…' : '撤销'}
                </button>
                <button
                  type="button"
                  onClick={() => setLastBatch(null)}
                  className="h-6 px-2 rounded border border-line-strong hover:bg-raised cursor-pointer"
                >
                  忽略
                </button>
              </div>
            </div>
          )}

          {/* Actual Leaflet + Geoman Map Canvas */}
          {viewAllowed ? (
            <GisMapCanvas
              bbox={mapBBox}
              images={imagesQuery.data?.items ?? []}
              imagePreviews={imagePreviews}
              features={filteredFeatures}
              selectedId={selectedId}
              selectedIds={batchMode ? batchIds : undefined}
              hoveredId={hoveredFeature?.id ?? null}
              toolMode={toolMode}
              canEdit={editAllowed}
              vertexEditEnabled={vertexEditEnabled}
              basemap={basemap}
              showOrtho={showOrtho}
              orthoOpacity={orthoOpacity}
              vectorOpacity={vectorOpacity}
              highlightLowConfidence={highlightLowConfidence}
              onBasemapFallback={() => {
                setBasemap('offline');
                pushToast(
                  'info',
                  '已自动切换至离线测绘网格底图',
                  '外部在线瓦片连接超时，本地网格与航拍正射演示影像不受影响',
                );
              }}
              onSelectFeature={(id) => {
                if (batchMode) {
                  // 批量模式下点图斑是勾选/取消勾选，点空白不改变已有选择
                  if (id) toggleBatchId(id);
                  return;
                }
                // 有未保存的草稿时不许直接换图斑：草稿会丢，而且用户往往没意识到
                if (draftDirty && id !== selectedId) {
                  pushToast(
                    'warning',
                    '当前图斑有未保存的修改',
                    '请先点「保存修改」，或点「放弃」后再切换图斑',
                  );
                  return;
                }
                setSelectedId(id);
                if (id) setRightTab('attributes');
              }}
              onHoverFeature={setHoveredFeature}
              onCursorMove={(lngLat, zoom) => {
                setCursorLngLat(lngLat);
                setMapZoom(zoom);
              }}
              onViewportChange={(b, z) => {
                setViewportBBox(b);
                setMapZoom(z);
              }}
              onDrawComplete={(geom) => setPendingDrawGeom(geom)}
              onGeometryDraft={(feature, geometry, cause) => {
                // 只记草稿：不请求、不升版本。真正写库在右侧「保存修改」。
                if (draftDirty && feature.id !== selectedId) {
                  pushToast('warning', '另一个图斑有未保存的修改', '请先保存或放弃，再编辑这个图斑');
                  return;
                }
                setDraftGeometry(geometry);
                setDraftGeometryCause(cause);
                if (feature.id !== selectedId) {
                  setSelectedId(feature.id);
                  setRightTab('attributes');
                  setVertexEditOverride('auto');
                }
              }}
              onEraseFeature={(feature) => {
                deletePolygonMutation.mutate({
                  feature,
                  reason: '橡皮工具删除误判多边形',
                });
              }}
              onInvalidGeometry={(msg) => {
                pushToast('error', '几何校验未通过（GEOMETRY_INVALID）', msg);
                queryClient.invalidateQueries({ queryKey: ['task-polygons', taskId] });
              }}
              commandRef={mapCmdRef}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-subtle p-6">
              <div className="bg-surface border border-line rounded-md p-6 max-w-md text-center">
                <div className="text-sm font-semibold text-ink">
                  当前任务状态为“{statusMeta.label}”，暂无可展示的矢量多边形
                </div>
                <p className="text-xs text-ink-3 mt-1.5 leading-relaxed">
                  按接口契约 §2.2，仅在 AI 推理完成进入“待审核”或“已完成”状态后开放地图矢量查看与编辑。
                </p>
              </div>
            </div>
          )}

          {/* F5 Floating Hover Attribute Card (appears <100ms, non-blocking) */}
          {hoveredFeature && (
            <div className="absolute bottom-11 right-3 z-[650] pointer-events-none w-[284px] bg-surface/96 border border-line-strong shadow-md rounded-md p-3 text-xs">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-line">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-3 h-3 rounded-[2px] shrink-0 border"
                    style={{
                      backgroundColor: LAND_COVER_MAP[hoveredFeature.properties.class_id].color,
                      borderColor: LAND_COVER_MAP[hoveredFeature.properties.class_id].borderColor,
                    }}
                  />
                  <span className="font-semibold text-ink truncate">
                    {LAND_COVER_MAP[hoveredFeature.properties.class_id].label}
                  </span>
                  <span className="font-mono-tabular text-[10.5px] text-ink-3">
                    #{hoveredFeature.properties.class_id}
                  </span>
                </div>
                <span className="text-[11px] text-ink-2 shrink-0">
                  {hoveredFeature.properties.source === 'ai' ? 'AI 推理' : '人工修正'}
                </span>
              </div>

              <dl className="mt-2 space-y-1.5 text-[11.5px]">
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3 shrink-0">
                    面积{USE_MOCK ? '（演示）' : ''}
                  </dt>
                  <dd className="font-mono-tabular text-ink text-right whitespace-nowrap">
                    {hoveredFeature.properties.area_mu.toFixed(2)} 亩 ·{' '}
                    {hoveredFeature.properties.area_m2.toLocaleString('zh-CN')} m²
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">AI 置信度</dt>
                  <dd
                    className={`font-mono-tabular ${
                      hoveredFeature.properties.confidence !== null &&
                      hoveredFeature.properties.confidence < 0.5
                        ? 'text-danger font-semibold'
                        : 'text-ink'
                    }`}
                  >
                    {hoveredFeature.properties.confidence !== null
                      ? `${(hoveredFeature.properties.confidence * 100).toFixed(1)}%`
                      : '人工新增（无）'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">最近修改</dt>
                  <dd className="font-mono-tabular text-ink-2">
                    {hoveredFeature.properties.modified_by?.username ?? 'AI 模型'} ·{' '}
                    {formatTimeShort(hoveredFeature.properties.modified_at)}
                  </dd>
                </div>
              </dl>

              {hoveredFeature.properties.confidence !== null &&
                hoveredFeature.properties.confidence < 0.5 && (
                  <div className="mt-2 pt-1.5 border-t border-danger/30 text-[11px] font-medium text-danger">
                    低置信度，请人工复核
                  </div>
                )}
            </div>
          )}

          {/* Bottom-Left Scientific Coordinate & Viewport Telemetry HUD */}
          <div className="absolute bottom-3 left-3 z-[600] bg-surface/92 border border-line rounded px-2.5 py-1 text-[11px] font-mono-tabular text-ink-2 flex items-center gap-2.5 pointer-events-none shadow-xs max-w-[calc(100%-24px)]">
            <span>
              {cursorLngLat
                ? `LNG ${cursorLngLat[0].toFixed(5)}°  LAT ${cursorLngLat[1].toFixed(5)}°`
                : `CENTER ${((mapBBox[0] + mapBBox[2]) / 2).toFixed(5)}°E, ${((mapBBox[1] + mapBBox[3]) / 2).toFixed(5)}°N`}
            </span>
            <span className="text-ink-3" aria-hidden="true">
              |
            </span>
            <span>EPSG:4326</span>
            <span className="text-ink-3" aria-hidden="true">
              |
            </span>
            <span>Z{mapZoom}</span>
            <span className="text-ink-3 hidden sm:inline" aria-hidden="true">
              |
            </span>
            <span className="hidden sm:inline" title="已按当前视口裁剪，缩放或平移后自动更新">
              显示 {filteredFeatures.length}/{classFilteredCount} 块
            </span>
            {perfEnabled && (
              <span className="hidden sm:inline font-mono-tabular text-warning">
                FPS {fps} · 选中顶点 {selectedVertexCount}
              </span>
            )}
          </div>
        </div>

        {/* RIGHT PANEL: Polygon Inspector / Live Stats / Version Audit */}
        <aside
          className={`${
            rightOpen ? 'w-[316px]' : 'w-0'
          } transition-[width] duration-150 bg-surface border-l border-line flex flex-col overflow-hidden shrink-0 z-20`}
        >
          <div className="w-[316px] h-full flex flex-col">
            {/* Right Panel Tab Strip */}
            <div className="px-2 pt-2 border-b border-line flex items-center justify-between shrink-0 bg-subtle">
              <div className="flex items-center gap-0.5">
                {(
                  [
                    { id: 'attributes' as const, label: t('tab_attributes'), Icon: FileSearch },
                    { id: 'stats' as const, label: t('tab_stats'), Icon: BarChart3 },
                    { id: 'versions' as const, label: t('tab_versions'), Icon: History },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = rightTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setRightTab(id)}
                      className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium border-b-2 -mb-px transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-accent text-accent-ink bg-surface rounded-t'
                          : 'border-transparent text-ink-2 hover:text-ink'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setRightOpen(false)}
                className="p-1.5 mb-1 text-ink-3 hover:text-ink cursor-pointer"
                title="折叠右侧属性栏"
                aria-label="折叠右侧属性栏"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Tab 1: Polygon Attributes & Inline Class Editor */}
            {rightTab === 'attributes' && (
              <div className="flex-1 overflow-y-auto gis-scroll p-4 text-xs">
                {!selectedFeature ? (
                  <div className="space-y-3">
                    <EmptyState
                      compact
                      icon={<MousePointerSquareDashed className="h-5 w-5" />}
                      title="尚未选中地块多边形"
                      description={
                        editAllowed
                          ? '在地图上单击任意多边形可查看其完整属性、置信度与历史归属，并直接修改地表类别或拖拽顶点调整边界。'
                          : '在地图上单击任意多边形可查看其完整属性、置信度、面积与历史修改记录。'
                      }
                    />
                    {task.last_review && (
                      <div className="p-3 bg-subtle border border-line rounded-lg">
                        <div className="font-medium text-ink">
                          最近审核记录（{task.last_review.by.username}）
                        </div>
                        <p className="text-[11.5px] text-ink-2 mt-1 leading-relaxed">
                          {task.last_review.comment ?? '无附加意见'}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Header summary */}
                    <div className="pb-3 border-b border-line">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-3.5 h-3.5 rounded-[2px] border shrink-0"
                            style={{
                              backgroundColor:
                                LAND_COVER_MAP[selectedFeature.properties.class_id].color,
                              borderColor:
                                LAND_COVER_MAP[selectedFeature.properties.class_id].borderColor,
                            }}
                          />
                          <span className="text-sm font-semibold text-ink">
                            {LAND_COVER_MAP[selectedFeature.properties.class_id].label}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-ink-3">
                            class_id={selectedFeature.properties.class_id}
                          </span>
                        </div>
                        <span className="font-mono-tabular text-[11px] text-ink-2">
                          更新于 v{selectedFeature.properties.updated_in_version}
                        </span>
                      </div>
                      <div className="mt-1 font-mono-tabular text-[11px] text-ink-3">
                        ID：{selectedFeature.id}
                      </div>
                    </div>

                    {/* Low confidence alert */}
                    {selectedFeature.properties.confidence !== null &&
                      selectedFeature.properties.confidence < 0.5 && (
                        <div className="p-2.5 bg-danger-soft border border-danger/30 rounded text-danger text-[11.5px] leading-relaxed">
                          <strong>低置信度，请人工复核：</strong>AI 识别置信度仅{' '}
                          <span className="font-mono-tabular font-semibold">
                            {(selectedFeature.properties.confidence * 100).toFixed(1)}%
                          </span>
                          ，请对照底层正射影像核实类别与边界。
                        </div>
                      )}

                    {/* Structured Attributes Table */}
                    <dl className="grid grid-cols-2 gap-y-2.5 gap-x-3 pb-3.5 border-b border-line">
                      <div>
                        <dt className="text-ink-3">
                          面积（亩）{USE_MOCK ? '·演示' : ''}
                        </dt>
                        <dd className="mt-0.5 font-mono-tabular text-sm font-semibold text-ink">
                          {selectedFeature.properties.area_mu.toFixed(4)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-3">
                          面积（m²）{USE_MOCK ? '·演示' : ''}
                        </dt>
                        <dd className="mt-0.5 font-mono-tabular text-sm font-semibold text-ink">
                          {selectedFeature.properties.area_m2.toLocaleString('zh-CN', {
                            minimumFractionDigits: 2,
                          })}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-3">AI 置信度</dt>
                        <dd className="mt-0.5 font-mono-tabular text-ink">
                          {selectedFeature.properties.confidence !== null
                            ? `${(selectedFeature.properties.confidence * 100).toFixed(1)}%`
                            : 'null（人工新增）'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-3">数据来源</dt>
                        <dd className="mt-0.5 text-ink">
                          {selectedFeature.properties.source === 'ai'
                            ? 'AI 自动分割 (ai)'
                            : '人工修正 (manual)'}
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-ink-3">最近修改人 / 时间</dt>
                        <dd className="mt-0.5 font-mono-tabular text-ink-2">
                          {selectedFeature.properties.modified_by?.username ?? 'AI 模型'} ·{' '}
                          {selectedFeature.properties.modified_at.slice(0, 19).replace('T', ' ')}
                        </dd>
                      </div>
                      {selectedFeature.properties.reason && (
                        <div className="col-span-2">
                          <dt className="text-ink-3">最近修改原因</dt>
                          <dd className="mt-0.5 text-ink-2 leading-relaxed">
                            {selectedFeature.properties.reason}
                          </dd>
                        </div>
                      )}
                    </dl>

                    {USE_MOCK && (
                      <div className="text-[11px] text-ink-3 leading-relaxed">
                        注：当前面积数值来自 Mock 演示接口；接入后端后统一由 PostGIS{' '}
                        <span className="font-mono-tabular">WGS84</span> 椭球计算面积。
                      </div>
                    )}

                    {/* 修改：几何与类别都先落草稿，点「保存修改」才一次性写库 */}
                    {editAllowed ? (
                      <div className="space-y-3 pt-1">
                        <div className="rounded-lg border border-line bg-subtle px-2.5 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-ink">修改</span>
                            {draftDirty ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 text-[10px] font-medium text-warning">
                                <span
                                  className="h-1.5 w-1.5 rounded-full bg-warning"
                                  aria-hidden="true"
                                />
                                未保存
                              </span>
                            ) : (
                              <span className="text-[10px] text-ink-3">未修改</span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] ${
                                geometryDirty
                                  ? 'border-accent/40 bg-accent/10 text-accent-ink'
                                  : 'border-line bg-surface text-ink-3'
                              }`}
                            >
                              边界{geometryDirty ? ' 已调整' : ' 未改'}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] ${
                                classDirty
                                  ? 'border-accent/40 bg-accent/10 text-accent-ink'
                                  : 'border-line bg-surface text-ink-3'
                              }`}
                            >
                              类别{' '}
                              {classDirty
                                ? `${LAND_COVER_MAP[selectedFeature.properties.class_id].label} → ${LAND_COVER_MAP[draftClassId].label}`
                                : '未改'}
                            </span>
                          </div>
                          <div className="mt-1.5 text-[10px] leading-relaxed text-ink-3">
                            几何与类别一起提交只生成一个版本；不点保存不会写库。
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-subtle px-2.5 py-2">
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-ink">顶点编辑</div>
                            <div className="text-[10px] leading-relaxed text-ink-3">
                              该图斑 {selectedVertexCount.toLocaleString('zh-CN')} 个顶点
                              {selectedVertexCount > vertexEditThreshold && !vertexEditEnabled
                                ? ' · 顶点较多，已默认关闭以保证流畅'
                                : vertexEditEnabled
                                  ? ' · 拖动白色手柄调整边界（改动先存草稿）'
                                  : ' · 已关闭'}
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-pressed={vertexEditEnabled}
                            onClick={() => {
                              if (vertexEditEnabled) {
                                setVertexEditOverride('off');
                                return;
                              }
                              // 8000+ 个顶点会被渲染成上万个句柄 DOM，先让用户确认再打开。
                              if (
                                selectedVertexCount > 4000 &&
                                !window.confirm(
                                  `该图斑有 ${selectedVertexCount.toLocaleString('zh-CN')} 个顶点，开启顶点编辑可能明显卡顿，确定继续？`,
                                )
                              ) {
                                return;
                              }
                              setVertexEditOverride('on');
                            }}
                            className={`shrink-0 rounded border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                              vertexEditEnabled
                                ? 'border-line bg-surface text-ink-2 hover:bg-raised'
                                : 'border-accent bg-accent text-on-accent hover:bg-accent-hover'
                            }`}
                          >
                            {vertexEditEnabled ? '关闭' : '开启'}
                          </button>
                        </div>

                        <div>
                          <div className="font-medium text-ink mb-2">修正地表类别</div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {LAND_COVER_CLASSES.map((cls) => {
                              const active = draftClassId === cls.class_id;
                              return (
                                <button
                                  key={cls.class_id}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => setDraftClassId(cls.class_id)}
                                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded border text-left transition-colors cursor-pointer ${
                                    active
                                      ? 'border-accent bg-accent/8 text-ink font-medium'
                                      : 'border-line hover:bg-raised text-ink-2'
                                  }`}
                                >
                                  <span
                                    className="w-2.5 h-2.5 rounded-[2px] border shrink-0"
                                    style={{
                                      backgroundColor: cls.color,
                                      borderColor: cls.borderColor,
                                    }}
                                  />
                                  <span className="flex-1 truncate">{cls.label}</span>
                                  <span className="font-mono-tabular text-[10px] text-ink-3">
                                    {cls.class_id}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="edit-poly-reason"
                            className="block text-[11px] font-medium text-ink-2 mb-1"
                          >
                            修改原因（写入版本审计日志）
                          </label>
                          <input
                            id="edit-poly-reason"
                            type="text"
                            maxLength={200}
                            value={draftReason}
                            onChange={(e) => setDraftReason(e.target.value)}
                            placeholder={
                              draftSuggestion
                                ? draftSuggestion
                                : '例如：AI 误判加油站顶棚为裸地，改为建筑'
                            }
                            className="w-full px-2.5 py-1.5 text-xs bg-surface border border-line-strong rounded focus:outline-none focus:border-accent"
                          />
                          <div className="mt-1 text-[10px] text-ink-3">
                            {draftSuggestion
                              ? `留空将记为：${draftSuggestion}`
                              : '改完边界或类别后会自动带出建议原因，可自行改写。'}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={!draftDirty || updatePolygonMutation.isPending}
                            onClick={saveDraft}
                            className="flex-1 py-1.5 px-3 text-xs font-medium text-on-accent bg-accent hover:bg-accent-hover disabled:opacity-45 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
                          >
                            {updatePolygonMutation.isPending
                              ? '正在保存...'
                              : draftDirty
                                ? `保存修改（生成 v${baseVersion + 1}）`
                                : '保存修改'}
                          </button>
                          <button
                            type="button"
                            disabled={!draftDirty || updatePolygonMutation.isPending}
                            onClick={discardDraft}
                            className="py-1.5 px-2.5 text-xs font-medium rounded border border-line bg-surface text-ink-2 hover:bg-raised disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          >
                            放弃
                          </button>

                          <button
                            type="button"
                            disabled={deletePolygonMutation.isPending}
                            onClick={() =>
                              deletePolygonMutation.mutate({
                                feature: selectedFeature,
                                reason: draftReason.trim() || '从属性面板删除多边形',
                              })
                            }
                            className="p-1.5 text-danger bg-surface hover:bg-danger-soft border border-danger/30 rounded transition-colors cursor-pointer"
                            title="删除当前地块"
                            aria-label="删除当前地块"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="p-2.5 bg-subtle border border-line rounded text-[11.5px] text-ink-2 leading-relaxed">
                        {reviewAllowed
                          ? '当前为审核审阅模式：审核员可核查地块边界、属性与面积统计，如需修正请点击右上角“驳回”交由调查员调整。'
                          : `当前处于只读模式（${task.status === 'done' ? '任务已终审锁定' : '当前角色无编辑权限'}），不可修改或删除多边形。`}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Live Area Statistics (F7) */}
            {rightTab === 'stats' && (
              <div className="flex-1 overflow-y-auto gis-scroll p-3.5 space-y-3.5 text-xs">
                {/* Scope Switcher */}
                <div className="flex items-center gap-1 p-0.5 bg-subtle rounded">
                  {(
                    [
                      { id: 'task' as const, label: '整个任务' },
                      { id: 'bbox' as const, label: '当前视野' },
                      { id: 'ids' as const, label: '选中地块' },
                    ] as const
                  ).map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => setStatsScope(sc.id)}
                      className={`flex-1 py-1 text-[11.5px] font-medium rounded transition-colors cursor-pointer ${
                        statsScope === sc.id
                          ? 'bg-surface text-ink shadow-xs'
                          : 'text-ink-2 hover:text-ink'
                      }`}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>

                {USE_MOCK && (
                  <div className="text-[11px] text-ink-3 leading-relaxed">
                    注：当前为演示面积；实际作业使用后端计算的 WGS84 椭球面积。
                  </div>
                )}

                {statsScope === 'ids' && !selectedId ? (
                  <div className="py-8 text-center text-ink-3">
                    请先在地图上单击选中一个地块以查看单地块面积统计。
                  </div>
                ) : statsQuery.isLoading ? (
                  <div className="py-8 text-center text-ink-3">正在加载面积统计...</div>
                ) : statsQuery.data ? (
                  <>
                    <div className="grid grid-cols-2 border border-line rounded bg-subtle divide-x divide-line">
                      <div className="p-2.5">
                        <div className="text-[10.5px] text-ink-3">总面积（亩）</div>
                        <div className="font-mono-tabular text-base font-semibold text-ink mt-0.5">
                          {statsQuery.data.total_area_mu.toFixed(2)}
                        </div>
                      </div>
                      <div className="p-2.5">
                        <div className="text-[10.5px] text-ink-3">总面积（m²）</div>
                        <div className="font-mono-tabular text-base font-semibold text-ink mt-0.5">
                          {statsQuery.data.total_area_m2.toLocaleString('zh-CN', {
                            maximumFractionDigits: 1,
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="border border-line rounded p-2 bg-surface">
                      <div className="text-[11px] text-ink-3 px-1 mb-1 flex justify-between">
                        <span>7 类面积分布（亩）</span>
                        <span className="font-mono-tabular">v{statsQuery.data.version}</span>
                      </div>
                      <MiniStatsChart stats={statsQuery.data} />
                    </div>

                    <div className="border border-line rounded overflow-hidden">
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead>
                          <tr className="bg-subtle border-b border-line text-ink-2">
                            <th className="py-1.5 pl-2.5 pr-1">类别</th>
                            <th className="py-1.5 px-1 text-right">块数</th>
                            <th className="py-1.5 px-1 text-right">亩</th>
                            <th className="py-1.5 pl-1 pr-2.5 text-right">占比</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line font-mono-tabular">
                          {statsQuery.data.items.map((item) => {
                            const cls = LAND_COVER_MAP[item.class_id];
                            return (
                              <tr key={item.class_id}>
                                <td className="py-1.5 pl-2.5 pr-1 font-sans">
                                  <span className="inline-flex items-center gap-1.5 text-ink">
                                    <span
                                      className="w-2.5 h-2.5 rounded-[2px] border shrink-0"
                                      style={{
                                        backgroundColor: cls.color,
                                        borderColor: cls.borderColor,
                                      }}
                                    />
                                    <span>{cls.label}</span>
                                  </span>
                                </td>
                                <td className="py-1.5 px-1 text-right text-ink-2">
                                  {item.polygon_count}
                                </td>
                                <td className="py-1.5 px-1 text-right text-ink">
                                  {item.area_mu.toFixed(2)}
                                </td>
                                <td className="py-1.5 pl-1 pr-2.5 text-right text-ink-2">
                                  {(item.ratio * 100).toFixed(1)}%
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : null}
              </div>
            )}

            {/* Tab 3: Version Audit Log */}
            {rightTab === 'versions' && (
              <div className="flex-1 overflow-y-auto gis-scroll p-3.5 text-xs">
                <div className="text-[11px] text-ink-3 mb-3 leading-relaxed">
                  多边形每次修改生成新版本；提交与审核记录保留当前版本号。
                  <Link className="mt-2 block font-medium text-accent-ink underline" to={'/tasks/' + task.id + '/versions'}>打开版本对比与恢复</Link>
                </div>

                {versionsQuery.isLoading ? (
                  <div className="py-6 text-center text-ink-3">加载版本历史...</div>
                ) : (versionsQuery.data?.items ?? []).length === 0 ? (
                  <div className="py-6 text-center text-ink-3">暂无版本记录</div>
                ) : (
                  <ol className="space-y-2.5">
                    {(versionsQuery.data?.items ?? []).map((ver, idx) => (
                      <li
                        key={`${ver.version}-${ver.change_type}-${idx}`}
                        className="p-2.5 border border-line rounded bg-subtle/60"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">
                            <span className="font-mono-tabular text-accent-ink mr-1.5">
                              v{ver.version}
                            </span>
                            {CHANGE_TYPE_LABELS[ver.change_type]}
                          </span>
                          <span className="font-mono-tabular text-[10.5px] text-ink-3">
                            {ver.polygon_count} 块
                          </span>
                        </div>
                        {ver.change_log && (
                          <p className="text-[11.5px] text-ink-2 mt-1 leading-relaxed">
                            {ver.change_log}
                          </p>
                        )}
                        <div className="mt-1.5 font-mono-tabular text-[10.5px] text-ink-3 flex items-center justify-between">
                          <span>{ver.changed_by?.username ?? 'AI 推理服务'}</span>
                          <span>{formatTimeShort(ver.changed_at)}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Draw Completion Dialog (Class Selection + Reason -> POST /tasks/{id}/polygons) */}
      <NewPolygonDialog
        open={Boolean(pendingDrawGeom)}
        defaultClassId={2}
        submitting={createPolygonMutation.isPending}
        topInset={TOP_BAR_HEIGHT}
        onCancel={() => setPendingDrawGeom(null)}
        onConfirm={(classId, reason) => {
          if (!pendingDrawGeom) return;
          createPolygonMutation.mutate({
            class_id: classId,
            geometry: pendingDrawGeom,
            reason,
          });
        }}
      />

      {/* Batch delete reason -> POST /tasks/{id}/polygons/batch (action=delete) */}
      <InputDialog
        open={batchDeleteOpen}
        title={`批量删除 ${batchIds.size} 个图斑`}
        description="删除会生成一个新版本，历史版本仍可回退；原因会写进版本记录供审核追溯。"
        label="删除原因（可留空，≤200 字）"
        placeholder="例如：AI 把同一栋楼切成了多块，人工合并前先清理碎块"
        confirmText="确认删除"
        variant="danger"
        submitting={batchMutation.isPending}
        topInset={TOP_BAR_HEIGHT}
        onClose={() => setBatchDeleteOpen(false)}
        onSubmit={confirmBatchDelete}
      />

      {/* Submit / Approve / Reject Workflow Dialog */}
      <ReviewActionDialog
        mode={reviewDialogMode}
        submitting={reviewWorkflowMutation.isPending}
        topInset={TOP_BAR_HEIGHT}
        onCancel={() => setReviewDialogMode(null)}
        onConfirm={(comment) => {
          if (!reviewDialogMode) return;
          reviewWorkflowMutation.mutate({ mode: reviewDialogMode, comment });
        }}
      />
    </div>
  );
}

function Undo2Icon() {
  return (
    <svg
      className="w-3.5 h-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </svg>
  );
}
