import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ChangeEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SurveyToolsNav } from '../components/SurveyToolsNav';
import { surveyTools } from '../api/surveyTools';
import { mainButton, toolButton } from '../components/SurveyControls';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Crosshair,
  Eye,
  FileWarning,
  Globe,
  ImagePlus,
  Layers,
  Loader2,
  Map as MapIcon,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import {
  USE_MOCK,
  imagesApi,
  inferenceApi,
  issuesApi,
  polygonsApi,
  qualityGateApi,
  statsApi,
  tasksApi,
} from '../api/endpoints';
import { SceneFootprintMap } from '../components/map/SceneFootprintMap';
import {
  LAND_COVER_CLASSES,
  LAND_COVER_MAP,
  canEditTaskPolygons,
  canStartInference,
  canViewTaskPolygons,
  isTaskParticipant,
} from '../constants/landCover';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import { createSampleGeoTiffFile } from '../utils/geotiffParser';
import { formatImageResolution } from '../utils/geo';
import {
  ApiError,
  type BBox,
  type ImageItem,
  type ImageUploadFailure,
  type PolygonFeature,
  type Progress,
  type TaskStatus,
} from '../types/api';

const STATUS_SWATCH_COLOR: Record<TaskStatus, string> = {
  pending: '#94A3B8',
  uploading: '#2563EB',
  inferring: '#D97706',
  reviewing: '#0F766E',
  done: '#15803D',
  failed: '#BE123C',
};

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatBBox(bbox: BBox | null): string {
  if (!bbox) return '—';
  return `${bbox[0].toFixed(4)}°E – ${bbox[2].toFixed(4)}°E, ${bbox[1].toFixed(4)}°N – ${bbox[3].toFixed(4)}°N`;
}

function formatEta(seconds: number | null): string {
  if (seconds == null || seconds <= 0) return '—';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem}s`;
}

function isTerminalProgress(status: Progress['status'] | undefined): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

/** 基期自检的严重级别（与后端 QualityFinding.severity 对齐） */
type QualitySeverity = 'info' | 'warning' | 'severe';

/** 一条自检发现：本次运行取报告里的 finding，刷新后由落库的 review_issue 还原 */
interface GateFindingView {
  key: string;
  ruleCode: string;
  severity: QualitySeverity;
  description: string;
}

const QUALITY_SEVERITY_META: Record<
  QualitySeverity,
  { label: string; badge: string; dot: string }
> = {
  severe: {
    label: '严重',
    badge: 'border-rose-200 bg-rose-50 text-rose-700',
    dot: 'bg-rose-500',
  },
  warning: {
    label: '建议',
    badge: 'border-amber-200 bg-amber-50 text-amber-800',
    dot: 'bg-amber-500',
  },
  info: {
    label: '提示',
    badge: 'border-slate-200 bg-slate-50 text-slate-600',
    dot: 'bg-slate-400',
  },
};

function formatGateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function revokeImagePreview(url: string | undefined): void {
  if (!USE_MOCK && url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

function bboxIntersects(a: BBox, b: BBox): boolean {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

function getFeatureBBox(feature: PolygonFeature): BBox {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  const polys =
    feature.geometry.type === 'Polygon'
      ? [feature.geometry.coordinates]
      : feature.geometry.coordinates;
  for (const poly of polys) {
    for (const ring of poly) {
      for (const [lng, lat] of ring) {
        if (lng < minLng) minLng = lng;
        if (lat < minLat) minLat = lat;
        if (lng > maxLng) maxLng = lng;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  return [minLng, minLat, maxLng, maxLat];
}

/**
 * 将 EPSG:4326 GeoJSON 多边形按指定景影像的 bbox 精确投影到 0..1000 x 0..750 SVG 视图空间，
 * 以便直接在原航拍图上叠加渲染 7 类预测分割结果。
 */
function featureToSvgPaths(feature: PolygonFeature, bbox: BBox, width = 1000, height = 750): string {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const lngSpan = Math.max(1e-7, maxLng - minLng);
  const latSpan = Math.max(1e-7, maxLat - minLat);
  const polys =
    feature.geometry.type === 'Polygon'
      ? [feature.geometry.coordinates]
      : feature.geometry.coordinates;

  const commands: string[] = [];
  for (const poly of polys) {
    for (const ring of poly) {
      if (!ring.length) continue;
      ring.forEach(([lng, lat], idx) => {
        const x = ((lng - minLng) / lngSpan) * width;
        const y = ((maxLat - lat) / latSpan) * height;
        commands.push(`${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
      });
      commands.push('Z');
    }
  }
  return commands.join(' ');
}

interface FailedRetryItem extends ImageUploadFailure {
  file?: File;
}

export function TaskPipelinePage() {
  const { id: taskId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const pushToast = useToastStore((s) => s.push);
  const { lang, statusLabel, classLabel } = useI18n();
  const isEn = lang === 'en';

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastFilesMapRef = useRef<Map<string, File>>(new Map());
  const prevProgressStatusRef = useRef<string | null>(null);
  const imagePreviewsRef = useRef(new Map<string, { url?: string }>());

  const [isDragging, setIsDragging] = useState(false);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [allowStandardImages, setAllowStandardImages] = useState(true);
  const [failedItems, setFailedItems] = useState<FailedRetryItem[]>([]);
  const [selectedImageIds, setSelectedImageIds] = useState<string[]>([]);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [modelChoice, setModelChoice] = useState<{ taskId: string; modelId: string }>();

  // WebSocket live progress state (used when USE_MOCK=false)
  const [wsProgress, setWsProgress] = useState<Progress | null>(null);
  const [pollingFallback, setPollingFallback] = useState(USE_MOCK);

  // Prediction preview controls
  const [activeSceneIndex, setActiveSceneIndex] = useState(0);
  const [maskOpacity, setMaskOpacity] = useState(0.52);
  const [holdingRaw, setHoldingRaw] = useState(false);
  const [highlightLowConf, setHighlightLowConf] = useState(true);

  // Satellite footprint locator map controls
  const [focusedImageId, setFocusedImageId] = useState<string | null>(null);
  const [showLocatorOverlay, setShowLocatorOverlay] = useState(true);
  const [locatorOpacity, setLocatorOpacity] = useState(0.75);

  // 辐射归一化：参考期单独保存，成功后仍能回看是哪一期做的基准
  const [harmonizeReferenceId, setHarmonizeReferenceId] = useState('');

  const taskQuery = useQuery({
    queryKey: ['task', taskId],
    queryFn: () => tasksApi.get(taskId!),
    enabled: Boolean(taskId && user),
  });

  const imagesQuery = useQuery({
    queryKey: ['images', taskId],
    queryFn: () => imagesApi.list(taskId!),
    enabled: Boolean(taskId && user),
  });

  // 参考期候选：只取最近的若干任务，够用且避免一次拉全库
  const referenceTasksQuery = useQuery({
    queryKey: ['tasks', 'harmonize-references', taskId, user?.id],
    queryFn: () => tasksApi.list({ page_size: 50, sort: 'created_at_desc' }),
    enabled: Boolean(taskId && user),
  });

  const task = taskQuery.data;
  const images = useMemo(() => imagesQuery.data?.items ?? [], [imagesQuery.data]);
  const isInferring = task?.status === 'inferring';
  const hasPredictions = Boolean(task && canViewTaskPolygons(task));
  const modelQuery = useQuery({
    queryKey: ['inference-model', user?.id, taskId],
    queryFn: inferenceApi.getModel,
    enabled: !USE_MOCK && Boolean(user && task && canStartInference(task)),
    retry: false,
  });
  const nextModel = modelQuery.data?.status === 'ok' ? modelQuery.data : undefined;
  const modelCatalog = Array.isArray(nextModel?.models) ? nextModel.models : undefined;
  const chosenModel = modelCatalog?.find((row) => row.available && modelChoice?.taskId === taskId && row.id === modelChoice?.modelId)
    ?? modelCatalog?.find((row) => row.available && row.id === nextModel?.default_model_id)
    ?? modelCatalog?.find((row) => row.available);
  const modelReference = modelCatalog ? chosenModel?.reference_url : nextModel?.reference_url;
  const modelUnavailable = modelCatalog ? !chosenModel : nextModel?.model_loaded === false;
  const checkingModel = !USE_MOCK && modelQuery.isPending;

  useEffect(() => {
    if (!modelChoice) return;
    if (modelChoice.taskId !== taskId || modelCatalog?.every((row) => row.id !== modelChoice.modelId || !row.available)) {
      setModelChoice(undefined);
    }
  }, [modelCatalog, modelChoice, taskId]);

  const progressQuery = useQuery({
    queryKey: ['progress', taskId],
    queryFn: () => inferenceApi.getProgress(taskId!),
    enabled: Boolean(taskId && user && (task?.status === 'inferring' || task?.status === 'failed')),
    refetchInterval: (query) => {
      const st = query.state.data?.status;
      if (task?.status !== 'inferring') return false;
      if (isTerminalProgress(st)) return false;
      if (!USE_MOCK && !pollingFallback) return false;
      return USE_MOCK ? 650 : 2000;
    },
  });

  const polygonsQuery = useQuery({
    queryKey: ['polygons', taskId],
    queryFn: () => polygonsApi.list(taskId!),
    enabled: Boolean(taskId && user && hasPredictions),
  });

  const statsQuery = useQuery({
    queryKey: ['stats', taskId],
    queryFn: () => statsApi.get(taskId!),
    enabled: Boolean(taskId && user && hasPredictions),
  });

  // Connect real WebSocket progress when USE_MOCK=false and task is inferring
  useEffect(() => {
    if (!taskId || !isInferring || USE_MOCK) {
      setWsProgress(null);
      setPollingFallback(true);
      return;
    }

    let listening = true;
    let usingPolling = false;
    let receivedTerminal = false;
    setWsProgress(null);
    setPollingFallback(false);
    const disconnect = inferenceApi.connectProgressWs(
      taskId,
      (progress) => {
        if (!listening || progress.task_id !== taskId) return;
        const terminal = isTerminalProgress(progress.status);
        if (!terminal && (usingPolling || receivedTerminal)) return;
        receivedTerminal = terminal;
        setWsProgress(progress);
      },
      () => {
        if (!listening || usingPolling) return;
        usingPolling = true;
        setWsProgress((progress) => (isTerminalProgress(progress?.status) ? progress : null));
        setPollingFallback(true);
        if (!receivedTerminal) {
          void queryClient.invalidateQueries({ queryKey: ['progress', taskId] });
        }
      },
    );
    return () => {
      listening = false;
      disconnect?.();
    };
  }, [taskId, isInferring, queryClient]);

  const activeProgress = wsProgress?.task_id === taskId ? wsProgress : (progressQuery.data ?? null);

  // Detect inference completion / failure and sync queries automatically
  useEffect(() => {
    const st = activeProgress?.status ?? null;
    if (!st || st === prevProgressStatusRef.current) return;
    prevProgressStatusRef.current = st;

    if (st === 'succeeded' && taskId) {
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['polygons', taskId] });
      queryClient.invalidateQueries({ queryKey: ['stats', taskId] });
      queryClient.invalidateQueries({ queryKey: ['versions', taskId] });
      pushToast(
        'success',
        isEn ? 'AI segmentation completed' : '模型预测已完成',
        isEn
          ? 'Prediction masks and vector polygons are ready for inspection and editing.'
          : '已生成 7 类预测矢量图斑，可在下方预览或直接进入地图编辑修正。',
      );
    } else if (st === 'failed' && taskId) {
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      pushToast(
        'error',
        isEn ? 'Inference failed' : '模型预测异常终止',
        activeProgress?.error ?? undefined,
      );
    }
  }, [activeProgress?.status, activeProgress?.error, isEn, pushToast, queryClient, taskId]);

  // Load image preview URLs for manifest thumbnails & prediction overlay
  useEffect(() => {
    const previews = imagePreviewsRef.current;
    setPreviewUrls({});
    return () => {
      for (const preview of previews.values()) revokeImagePreview(preview.url);
      previews.clear();
    };
  }, [taskId]);

  useEffect(() => {
    const previews = imagePreviewsRef.current;
    const imageIds = new Set(images.map((image) => image.id));
    const removedIds: string[] = [];
    for (const [imageId, preview] of previews) {
      if (imageIds.has(imageId)) continue;
      revokeImagePreview(preview.url);
      previews.delete(imageId);
      removedIds.push(imageId);
    }

    if (removedIds.length > 0) {
      setPreviewUrls((prev) => {
        const next = { ...prev };
        for (const imageId of removedIds) delete next[imageId];
        return next;
      });
    }

    for (const image of images) {
      if (previews.has(image.id)) continue;
      const preview: { url?: string } = {};
      previews.set(image.id, preview);
      void imagesApi.getPreviewUrl(image).then(
        (url) => {
          if (previews.get(image.id) !== preview) {
            revokeImagePreview(url);
            return;
          }
          preview.url = url;
          setPreviewUrls((prev) => ({ ...prev, [image.id]: url }));
        },
        () => {
          if (previews.get(image.id) === preview) previews.delete(image.id);
        },
      );
    }
  }, [images, taskId]);

  // Keep activeSceneIndex in bounds
  useEffect(() => {
    if (activeSceneIndex >= images.length && images.length > 0) {
      setActiveSceneIndex(0);
    }
  }, [activeSceneIndex, images.length]);

  const canModifyPipeline = useMemo(() => {
    if (!task || !user) return false;
    if (user.role === 'reviewer') return false;
    if (!isTaskParticipant(task, user) && user.role !== 'admin') return false;
    return task.status === 'pending' || task.status === 'uploading' || task.status === 'failed';
  }, [task, user]);

  const canCancelActiveInference = useMemo(() => {
    if (!task || !user) return false;
    if (task.status !== 'inferring') return false;
    return isTaskParticipant(task, user) || user.role === 'admin';
  }, [task, user]);

  const referenceTasks = useMemo(
    () => (referenceTasksQuery.data?.items ?? []).filter((t) => t.id !== taskId),
    [referenceTasksQuery.data, taskId],
  );

  // 把「为什么不能点」集中表述，按钮禁用与提示文案保持同一个原因
  const harmonizeLockedReason = useMemo(() => {
    if (!task) return null;
    if (task.status === 'reviewing' || task.status === 'done') {
      return isEn
        ? 'Task is under review or archived; the basemap is frozen (server returns 409).'
        : '任务已进入审核或已归档，底图已冻结（后端会返回 409）；如需重新归一化请先驳回。';
    }
    if (!canModifyPipeline) {
      return isEn
        ? 'Only the task owner (surveyor) or an admin can run normalization.'
        : '仅任务创建调查员或管理员可以执行辐射归一化。';
    }
    return null;
  }, [task, canModifyPipeline, isEn]);

  const [confirmManual, setConfirmManual] = useState(false);
  const manual = useMutation({
    mutationFn: (id: string) => surveyTools.startManual(id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['task',updated.id], updated);
      void queryClient.invalidateQueries({queryKey:['tasks']});
      void queryClient.invalidateQueries({queryKey:['task',updated.id]});
      navigate('/tasks/' + updated.id + '/edit?tool=draw');
    },
    onError: (error) => {
      pushToast('error', isEn ? 'Could not start manual mapping' : '未能开始人工绘图', error.message);
      void queryClient.invalidateQueries({queryKey:['task',taskId]});
    },
  });

  const uploadMutation = useMutation({
    mutationFn: (files: File[]) => {
      setUploadPercent(0);
      return imagesApi.upload(taskId!, files, {
        allowStandardImagesInMock: allowStandardImages,
        onUploadProgress: (pct) => setUploadPercent(pct),
      });
    },
    onSuccess: (res) => {
      setUploadPercent(null);
      queryClient.invalidateQueries({ queryKey: ['images', taskId] });
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });

      if (res.uploaded.length > 0) {
        const realGeoCount = res.uploaded.filter(
          (img) => img.geo_source === 'geotiff' || img.geo_source === 'exif_gps',
        ).length;
        const firstGeo = res.uploaded.find(
          (img) => img.geo_source === 'geotiff' || img.geo_source === 'exif_gps',
        );
        if (firstGeo) {
          setFocusedImageId(firstGeo.id);
        }
        const geoSummary =
          realGeoCount > 0
            ? isEn
              ? `${realGeoCount} scene(s) georeferenced directly onto Esri Satellite via real CRS / EXIF GPS.`
              : `其中 ${realGeoCount} 景已自动解析真实经纬度与投影坐标系，并精准落位至 Esri 卫星底图。`
            : undefined;
        pushToast(
          'success',
          isEn
            ? `Imported ${res.uploaded.length} aerial scene(s)`
            : `成功导入 ${res.uploaded.length} 景航拍影像`,
          res.failed.length > 0
            ? isEn
              ? `${res.failed.length} file(s) skipped — see validation details below.`
              : `另有 ${res.failed.length} 个文件未通过校验，可在下方重试。`
            : geoSummary,
        );
      }

      if (res.failed.length > 0) {
        const enriched: FailedRetryItem[] = res.failed.map((f) => ({
          ...f,
          file: lastFilesMapRef.current.get(f.filename),
        }));
        setFailedItems(enriched);
        if (res.uploaded.length === 0) {
          pushToast(
            'warning',
            isEn ? 'Files failed validation' : '导入文件未通过格式校验',
            res.failed[0]?.message,
          );
        }
      } else {
        setFailedItems([]);
      }
    },
    onError: (err) => {
      setUploadPercent(null);
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('error', isEn ? 'Upload failed' : '影像上传失败', msg);
    },
  });

  const deleteImageMutation = useMutation({
    mutationFn: (imageId: string) => imagesApi.remove(imageId),
    onSuccess: (_data, deletedId) => {
      setSelectedImageIds((prev) => prev.filter((id) => id !== deletedId));
      queryClient.invalidateQueries({ queryKey: ['images', taskId] });
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      pushToast('info', isEn ? 'Image removed' : '已移除该景影像');
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('error', isEn ? 'Failed to remove image' : '删除影像失败', msg);
    },
  });

  const harmonizeMutation = useMutation({
    mutationFn: (referenceTaskId: string) =>
      imagesApi.harmonize(taskId!, {
        reference_task_id: referenceTaskId,
        method: 'histogram_match',
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['images', taskId] });
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      pushToast(
        'success',
        isEn ? 'Radiometric normalization finished' : '辐射归一化完成',
        isEn
          ? `Gain ${res.gain.toFixed(2)} · ${res.normalized} scene(s) rewritten`
          : `增益比 ${res.gain.toFixed(2)} · 已重写 ${res.normalized} 景影像的灰度分布`,
      );
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        // 状态可能刚变为审核中/已完成，刷新任务让按钮的禁用原因同步更新
        queryClient.invalidateQueries({ queryKey: ['task', taskId] });
        pushToast(
          'warning',
          isEn ? 'Task state changed' : '任务状态已变化，底图被冻结',
          err.message,
        );
        return;
      }
      pushToast(
        'error',
        isEn ? 'Normalization failed' : '辐射归一化失败',
        err instanceof ApiError ? err.message : err instanceof Error ? err.message : undefined,
      );
    },
  });

  const harmonizeReferenceName = useMemo(() => {
    const result = harmonizeMutation.data;
    if (!result) return '';
    const hit = referenceTasks.find((t) => t.id === result.reference_task_id);
    return hit?.name ?? result.reference_task_id;
  }, [harmonizeMutation.data, referenceTasks]);

  const startInferenceMutation = useMutation({
    mutationFn: () => {
      prevProgressStatusRef.current = null;
      return inferenceApi.start(taskId!, {
        image_ids: selectedImageIds.length > 0 ? selectedImageIds : null,
        ...(chosenModel ? { model: chosenModel.id } : {}),
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['progress', taskId] });
      pushToast(
        'info',
        isEn ? 'Model inference started' : '已下发模型预测任务',
        isEn
          ? `Queued ${res.inference_ids.length} scene(s) · ${res.patches_total} patches`
          : `共 ${res.inference_ids.length} 景影像 · ${res.patches_total} 个切片正在推理`,
      );
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('error', isEn ? 'Failed to start inference' : '启动模型预测失败', msg);
    },
  });

  const cancelInferenceMutation = useMutation({
    mutationFn: () => inferenceApi.cancel(taskId!),
    onSuccess: () => {
      prevProgressStatusRef.current = 'cancelled';
      setWsProgress(null);
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['progress', taskId] });
      pushToast(
        'info',
        isEn ? 'Inference cancelled' : '已取消模型推理',
        isEn
          ? 'Task reverted to Ready state; partial patches discarded.'
          : '已丢弃未完成中间切片，任务回退至待分析状态。',
      );
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('error', isEn ? 'Failed to cancel inference' : '取消推理失败', msg);
    },
  });

  // 自检结果会落到 review_issues（source=quality_gate），这里统一让任务工作区相关查询失效
  const invalidateTaskWorkspace = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['task', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['images', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['polygons', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['stats', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['versions', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['progress', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['qualityGate', taskId] });
    void queryClient.invalidateQueries({ queryKey: ['tasks'] });
  }, [queryClient, taskId]);

  // 刷新后用落库的自检问题还原「上次运行」；有本次报告时以本次为准
  const qualityGateQuery = useQuery({
    queryKey: ['qualityGate', taskId],
    queryFn: () => issuesApi.list(taskId!, { source: 'quality_gate' }),
    enabled: Boolean(taskId && user),
  });

  const qualityGateMutation = useMutation({
    mutationFn: () => qualityGateApi.run(taskId!),
    onSuccess: (report) => {
      invalidateTaskWorkspace();
      pushToast(
        'success',
        `自检完成：${report.findings.length} 条发现`,
        report.findings.length === 0
          ? '四条规则均通过，可作为变化分析的基期。'
          : '结果已记入审核问题（只提示，不阻断流程）。',
      );
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        // 非参与人后端返回 404、无权限返回 403：直接透出后端 message，页面不崩
        pushToast(
          'error',
          err.status === 403 || err.status === 404 ? '无法运行基期自检' : '基期自检未能完成',
          err.message,
        );
        return;
      }
      pushToast(
        'error',
        '基期自检未能完成',
        err instanceof Error ? err.message : '请稍后重试。',
      );
    },
  });

  const handleFilesSelected = useCallback(
    (fileList: FileList | File[]) => {
      const arr = Array.from(fileList);
      if (arr.length === 0 || !canModifyPipeline) return;
      for (const f of arr) {
        lastFilesMapRef.current.set(f.name, f);
      }
      uploadMutation.mutate(arr);
    },
    [canModifyPipeline, uploadMutation],
  );

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      handleFilesSelected(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!canModifyPipeline) return;
    if (e.dataTransfer.files?.length) {
      handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handleLoadDemoBatch = () => {
    if (!canModifyPipeline || uploadMutation.isPending) return;
    const baseIdx = images.length + 1;
    // Build 3 genuine standards-compliant GeoTIFFs with real EPSG:32650 UTM 50N coordinates
    // located on Fuyang Dongzhou Island farmland & riverfront (Hangzhou, China) so the real
    // geotiff + proj4 parser extracts authentic coordinates and overlays them on Esri Satellite.
    const anchorLng = 120.021;
    const anchorLat = 30.068;
    const tileW = 0.0052;
    const tileH = 0.0038;
    const demoFiles = [0, 1, 2].map((offset) => {
      const idx = String(baseIdx + offset).padStart(2, '0');
      const minLng = anchorLng + offset * tileW;
      const maxLng = minLng + tileW;
      return createSampleGeoTiffFile({
        filename: `oem_dongzhou_utm50n_${idx}.tif`,
        epsg: 32650,
        wgs84BBox: [minLng, anchorLat, maxLng, anchorLat + tileH],
        width: 256,
        height: 192,
        seed: 21 + baseIdx + offset * 7,
      });
    });
    handleFilesSelected(demoFiles);
  };

  const handleRetryFailed = () => {
    const retryFiles = failedItems.map((f) => f.file).filter((f): f is File => Boolean(f));
    if (retryFiles.length === 0) return;
    handleFilesSelected(retryFiles);
  };

  const toggleImageSelect = (imgId: string) => {
    setSelectedImageIds((prev) =>
      prev.includes(imgId) ? prev.filter((id) => id !== imgId) : [...prev, imgId],
    );
  };

  const toggleSelectAllImages = () => {
    if (selectedImageIds.length === images.length) {
      setSelectedImageIds([]);
    } else {
      setSelectedImageIds(images.map((i) => i.id));
    }
  };

  // Prediction preview data
  const activeScene: ImageItem | null = images[activeSceneIndex] ?? null;
  const allFeatures = useMemo(() => polygonsQuery.data?.features ?? [], [polygonsQuery.data]);
  const sceneFeatures = useMemo(() => {
    if (!activeScene) return allFeatures;
    return allFeatures.filter((f) => bboxIntersects(getFeatureBBox(f), activeScene.bbox));
  }, [activeScene, allFeatures]);

  const lowConfidenceCount = useMemo(
    () =>
      allFeatures.filter(
        (f) => f.properties.confidence != null && f.properties.confidence < 0.5,
      ).length,
    [allFeatures],
  );

  const selectedPatchesTotal = useMemo(() => {
    const targetImages =
      selectedImageIds.length > 0
        ? images.filter((i) => selectedImageIds.includes(i.id))
        : images;
    return targetImages.reduce((sum, img) => sum + img.patches_count, 0);
  }, [images, selectedImageIds]);

  const stepStates = useMemo(() => {
    const st = task?.status;
    const s1: 'done' | 'active' | 'pending' =
      images.length > 0 && st !== 'pending' ? 'done' : 'active';
    const s2: 'done' | 'active' | 'pending' =
      st === 'reviewing' || st === 'done'
        ? 'done'
        : st === 'uploading' || st === 'inferring' || st === 'failed'
          ? 'active'
          : 'pending';
    const s3: 'done' | 'active' | 'pending' =
      st === 'done' ? 'done' : st === 'reviewing' ? 'active' : 'pending';
    return { s1, s2, s3 };
  }, [task?.status, images.length]);

  if (taskQuery.isLoading) {
    return (
      <div className="max-w-[1440px] mx-auto px-5 lg:px-8 py-8">
        <div className="flex items-center gap-2 text-xs text-[#71717A]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{isEn ? 'Loading task pipeline...' : '正在加载任务影像与推理工作台...'}</span>
        </div>
      </div>
    );
  }

  if (taskQuery.isError || !task) {
    return (
      <div className="max-w-[1440px] mx-auto px-5 lg:px-8 py-12">
        <div className="bg-white border border-rose-200 rounded p-6 max-w-lg mx-auto text-center">
          <AlertCircle className="w-5 h-5 text-rose-600 mx-auto mb-2" />
          <div className="text-sm font-medium text-[#18181B]">
            {isEn ? 'Task not found or access denied' : '任务不存在或无权访问'}
          </div>
          <p className="text-xs text-[#71717A] mt-1">
            {(taskQuery.error as Error)?.message ?? ''}
          </p>
          <button
            type="button"
            onClick={() => navigate('/tasks')}
            className="mt-4 h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] rounded hover:bg-[#153A50] cursor-pointer"
          >
            {isEn ? 'Back to Tasks' : '返回调查任务列表'}
          </button>
        </div>
      </div>
    );
  }

  const canEditMap = canEditTaskPolygons(task, user);

  // 基期自检：本次运行的报告优先；刷新后用落库的自检问题还原「上次运行」
  const gateReport = qualityGateMutation.data ?? null;
  const gateStoredIssues = qualityGateQuery.data ?? [];
  const gateOpenIssues = gateStoredIssues.filter((issue) => issue.status === 'open');
  const gateFindings: GateFindingView[] = gateReport
    ? gateReport.findings.map((finding, index) => ({
        key: finding.issue_id ?? `${finding.rule_code}-${index}`,
        ruleCode: finding.rule_code,
        severity: finding.severity,
        description: finding.description,
      }))
    : gateOpenIssues.map((issue) => ({
        key: issue.id,
        ruleCode: issue.rule_code ?? 'quality_gate',
        severity: issue.severity ?? 'warning',
        description: issue.comment,
      }));
  const gateCounts: Record<QualitySeverity, number> = { severe: 0, warning: 0, info: 0 };
  if (gateReport) {
    gateCounts.severe = gateReport.summary.severe;
    gateCounts.warning = gateReport.summary.warning;
    gateCounts.info = gateReport.summary.info;
  } else {
    for (const finding of gateFindings) gateCounts[finding.severity] += 1;
  }
  // raised_at 最新的一条即「上次运行」时间（刷新后没有 ran_at 可用）
  const gateLastRunAt = gateStoredIssues.reduce<string | null>((latest, issue) => {
    if (!latest) return issue.raised_at;
    return new Date(issue.raised_at).getTime() > new Date(latest).getTime()
      ? issue.raised_at
      : latest;
  }, null);
  const gateShowResult = Boolean(gateReport) || gateStoredIssues.length > 0;

  return (
    <div className="max-w-[1440px] mx-auto px-5 lg:px-8 py-5 space-y-5">
      {/* Top Breadcrumb & Title Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#E4E7EC]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-[#71717A]">
            <Link
              to="/tasks"
              className="inline-flex items-center gap-1 hover:text-[#18181B] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{isEn ? 'Survey Tasks' : '调查任务'}</span>
            </Link>
            <span>/</span>
            <span className="font-mono-tabular">{task.id}</span>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-[18px] font-semibold tracking-tight text-[#18181B] leading-snug">
              {task.name}
            </h1>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#18181B]">
              <span
                className="w-2 h-2 rounded-[1px]"
                style={{ backgroundColor: STATUS_SWATCH_COLOR[task.status] }}
              />
              {statusLabel(task.status)}
            </span>
            {task.current_version > 0 && (
              <span className="text-xs font-mono-tabular text-[#71717A]">
                v{task.current_version}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#71717A] font-mono-tabular">
            <span>
              {images.length} {isEn ? 'scenes' : '景影像'}
            </span>
            <span>·</span>
            <span>WGS84: {formatBBox(task.bbox)}</span>
            {task.deadline && (
              <>
                <span>·</span>
                <span>
                  {isEn ? 'Due' : '截止'} {task.deadline}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hasPredictions && (
            <>
              <button
                type="button"
                onClick={() => navigate(`/tasks/${task.id}/stats`)}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#3F3F46] bg-white border border-[#D0D5DD] rounded hover:bg-[#F7F8FA] transition-colors cursor-pointer"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>{isEn ? 'Area Stats' : '面积统计'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  navigate(
                    user?.role === 'reviewer' ? `/reviews/${task.id}` : `/tasks/${task.id}/edit`,
                  )
                }
                className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded transition-colors cursor-pointer"
              >
                <MapIcon className="w-3.5 h-3.5" />
                <span>
                  {canEditMap
                    ? isEn
                      ? 'Open Map Editor'
                      : '进入地图编辑修正'
                    : isEn
                      ? 'Inspect on Map'
                      : '查看地图成果'}
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      <SurveyToolsNav task={task} />
      {!USE_MOCK && user?.role === 'surveyor' && isTaskParticipant(task,user) && canStartInference(task) && images.length > 0 &&
        <section className="flex flex-wrap items-center justify-between gap-3 rounded border border-slate-200 bg-white px-4 py-3">
          <div><h2 className="text-sm font-semibold">{isEn ? 'Manual mapping from imagery' : '从影像开始人工绘图'}</h2>
            <p className="mt-1 text-xs text-slate-600">{isEn ? 'Finish uploading scenes first. Starting manual mapping locks this image set and opens an empty editable version.' : '请先传齐影像。开始后将锁定本批影像，并在地图编辑器中建立空白版本，供你逐块描绘。'}</p></div>
          <div className="flex gap-2">{confirmManual && <button className={toolButton} disabled={manual.isPending} onClick={() => setConfirmManual(false)}>{isEn ? 'Cancel' : '取消'}</button>}
            <button className={mainButton} disabled={manual.isPending || startInferenceMutation.isPending || uploadMutation.isPending || deleteImageMutation.isPending}
              onClick={() => confirmManual ? manual.mutate(task.id) : setConfirmManual(true)}>
              {confirmManual ? (isEn ? 'Confirm and open editor' : '确认并进入编辑器') : (isEn ? 'Start manual mapping' : '开始人工绘图')}</button></div>
        </section>}

      {/* 3-Step Pipeline Status Rail */}
      <div className="grid grid-cols-1 md:grid-cols-3 border border-[#E4E7EC] rounded bg-white divide-y md:divide-y-0 md:divide-x divide-[#E4E7EC]">
        {[
          {
            num: '01',
            title: isEn ? 'Batch Aerial Import' : '批量导入航拍影像',
            desc: isEn
              ? `${images.length} / 50 scenes queued (GeoTIFF / preview)`
              : `已入库 ${images.length} / 50 景，支持多图批量拖拽`,
            state: stepStates.s1,
          },
          {
            num: '02',
            title: isEn ? 'Model Segmentation' : '模型预测与进度监控',
            desc: isEn
              ? 'Dispatches POST /tasks/{id}/infer & tracks patches'
              : '对接模型推理接口，实时追踪切片预测进度',
            state: stepStates.s2,
          },
          {
            num: '03',
            title: isEn ? 'Prediction Preview & Map Edit' : '预测图预览与地图修正',
            desc: isEn
              ? 'Inspect 7-class mask overlay & hand off to Geoman editor'
              : '对照原图核验 7 类预测结果，无缝衔接矢量修正',
            state: stepStates.s3,
          },
        ].map((step) => (
          <div key={step.num} className="px-4 py-3 flex items-start gap-3">
            <span
              className={`mt-0.5 w-6 h-6 rounded text-[11px] font-mono-tabular font-semibold inline-flex items-center justify-center shrink-0 ${
                step.state === 'done'
                  ? 'bg-emerald-600/12 text-emerald-700'
                  : step.state === 'active'
                    ? 'bg-[#1B4965] text-white'
                    : 'bg-[#F4F4F5] text-[#71717A]'
              }`}
            >
              {step.state === 'done' ? <Check className="w-3.5 h-3.5" /> : step.num}
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[#18181B] leading-snug">
                {step.title}
              </div>
              <div className="text-[11.5px] text-[#71717A] mt-0.5 leading-snug">{step.desc}</div>
            </div>
          </div>
        ))}
      </div>

      {/* STAGE 3 (Promoted to top when predictions already exist so surveyor immediately sees the predicted map + handoff!) */}
      {hasPredictions && (
        <section className="bg-white border border-[#E4E7EC] rounded overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E4E7EC] bg-[#FAFAFB] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#1B4965]" />
              <h2 className="text-[14px] font-semibold text-[#18181B]">
                {isEn
                  ? 'Survey polygons and map editing'
                  : '调查图斑预览与地图编辑'}
              </h2>
              <span className="text-xs font-mono-tabular text-[#71717A]">
                · {allFeatures.length} {isEn ? 'polygons' : '个图斑'}
                {lowConfidenceCount > 0 &&
                  ` · ${lowConfidenceCount} ${isEn ? 'low-conf (<50%)' : '处低置信度 (<50%)'}`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 text-[#52525B] select-none">
                <span>{isEn ? 'Overlay opacity' : '图斑透明度'}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(maskOpacity * 100)}
                  onChange={(e) => setMaskOpacity(Number(e.target.value) / 100)}
                  className="w-20 accent-[#1B4965] cursor-pointer"
                />
                <span className="font-mono-tabular w-8 text-right">
                  {Math.round(maskOpacity * 100)}%
                </span>
              </label>

              <label className="inline-flex items-center gap-1.5 text-[#52525B] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={highlightLowConf}
                  onChange={(e) => setHighlightLowConf(e.target.checked)}
                  className="accent-rose-600"
                />
                <span>{isEn ? 'Flag <50% conf' : '标红低置信度'}</span>
              </label>

              <button
                type="button"
                onMouseDown={() => setHoldingRaw(true)}
                onMouseUp={() => setHoldingRaw(false)}
                onMouseLeave={() => setHoldingRaw(false)}
                onTouchStart={() => setHoldingRaw(true)}
                onTouchEnd={() => setHoldingRaw(false)}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 text-xs bg-white border border-[#D0D5DD] rounded text-[#3F3F46] hover:bg-[#F4F4F5] select-none cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{isEn ? 'Hold for Raw Image' : '按住对比原图'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#E4E7EC]">
            {/* Left: Aerial Image + Vector Prediction Mask Overlay */}
            <div className="lg:col-span-8 p-4 space-y-3">
              {images.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {images.map((img, idx) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => setActiveSceneIndex(idx)}
                      className={`h-7 px-2.5 text-xs rounded border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        idx === activeSceneIndex
                          ? 'bg-[#1B4965] text-white border-[#1B4965]'
                          : 'bg-white text-[#52525B] border-[#D0D5DD] hover:border-[#1B4965]'
                      }`}
                    >
                      #{idx + 1} {img.filename}
                    </button>
                  ))}
                </div>
              )}

              <div className="relative aspect-[4/3] w-full bg-[#0F172A] border border-[#E4E7EC] rounded overflow-hidden select-none">
                {activeScene && previewUrls[activeScene.id] ? (
                  <img
                    src={previewUrls[activeScene.id]}
                    alt={activeScene.filename}
                    className="w-full h-full object-cover"
                    draggable={false}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                    {isEn ? 'Loading aerial imagery preview...' : '正在加载航拍正射影像...'}
                  </div>
                )}

                {/* 7-Class Predicted Polygons SVG Overlay aligned precisely to activeScene.bbox */}
                {activeScene && !holdingRaw && sceneFeatures.length > 0 && (
                  <svg
                    viewBox="0 0 1000 750"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {sceneFeatures.map((feat) => {
                      const cls = LAND_COVER_MAP[feat.properties.class_id];
                      const isLowConf =
                        highlightLowConf &&
                        feat.properties.confidence != null &&
                        feat.properties.confidence < 0.5;
                      const d = featureToSvgPaths(feat, activeScene.bbox, 1000, 750);
                      return (
                        <path
                          key={feat.id}
                          d={d}
                          fill={cls.color}
                          fillOpacity={maskOpacity}
                          stroke={isLowConf ? '#E11D48' : cls.borderColor}
                          strokeWidth={isLowConf ? 3 : 1.4}
                          strokeDasharray={isLowConf ? '8 5' : undefined}
                        />
                      );
                    })}
                  </svg>
                )}

                <div className="absolute left-2.5 bottom-2.5 px-2 py-1 rounded bg-zinc-950/70 text-[11px] font-mono-tabular text-zinc-100">
                  {holdingRaw
                    ? isEn
                      ? 'RAW AERIAL IMAGE'
                      : '原航拍影像对照'
                    : `${activeScene?.filename ?? 'Scene'} · ${sceneFeatures.length} ${
                        isEn ? 'parcels' : '图斑'
                      }`}
                </div>
              </div>
            </div>

            {/* Right: Class Distribution & Handoff CTA */}
            <div className="lg:col-span-4 p-4 flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div>
                  <div className="text-xs font-semibold text-[#18181B]">
                    {isEn ? 'Land cover classes' : '7 类地表覆盖概览'}
                  </div>
                  <p className="text-[11.5px] text-[#71717A] mt-0.5">
                    {USE_MOCK
                      ? isEn
                        ? 'Mock preview areas. The backend measures live results on the WGS84 ellipsoid.'
                        : '当前为模拟演示面积。实际作业由后端计算 WGS84 椭球面积。'
                      : isEn
                        ? 'WGS84 ellipsoidal area statistics from the backend.'
                        : '以下为后端计算的 WGS84 椭球面积。'}
                  </p>
                </div>

                {/* Stacked distribution bar */}
                {statsQuery.data && statsQuery.data.items.length > 0 && (
                  <>
                    <div className="h-2.5 w-full rounded-sm overflow-hidden flex bg-[#F4F4F5]">
                      {statsQuery.data.items
                        .filter((it) => it.ratio > 0)
                        .map((it) => (
                          <div
                            key={it.class_id}
                            style={{
                              width: `${Math.max(1.5, it.ratio * 100)}%`,
                              backgroundColor: LAND_COVER_MAP[it.class_id].color,
                            }}
                            title={`${classLabel(it.class_id)}: ${(it.ratio * 100).toFixed(1)}%`}
                          />
                        ))}
                    </div>

                    <div className="divide-y divide-[#F1F3F5] text-xs">
                      {LAND_COVER_CLASSES.map((cls) => {
                        const stat = statsQuery.data?.items.find((i) => i.class_id === cls.class_id);
                        return (
                          <div
                            key={cls.class_id}
                            className="py-1.5 flex items-center justify-between gap-2"
                          >
                            <div className="inline-flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-[2px] shrink-0 border border-black/15"
                                style={{ backgroundColor: cls.color }}
                              />
                              <span className="text-[#18181B] truncate">
                                {classLabel(cls.class_id)}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 font-mono-tabular text-[#52525B] shrink-0">
                              <span>{stat?.polygon_count ?? 0}</span>
                              <span className="w-12 text-right">
                                {((stat?.ratio ?? 0) * 100).toFixed(1)}%
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {lowConfidenceCount > 0 && (
                  <div className="p-2.5 rounded bg-rose-50/70 border border-rose-200/80 text-xs text-rose-800 leading-relaxed">
                    {isEn
                      ? `${lowConfidenceCount} predicted parcel(s) have confidence < 50% (outlined in dashed red). Inspect and correct them in the Map Editor before submitting for review.`
                      : `检测到 ${lowConfidenceCount} 处低置信度图斑（红色虚线框标注），建议进入地图编辑器逐一复核类别或修正顶点边界后再提交审核。`}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[#E4E7EC] space-y-2">
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      user?.role === 'reviewer' ? `/reviews/${task.id}` : `/tasks/${task.id}/edit`,
                    )
                  }
                  className="w-full h-9 px-4 inline-flex items-center justify-center gap-2 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded transition-colors cursor-pointer"
                >
                  <MapIcon className="w-3.5 h-3.5" />
                  <span>
                    {canEditMap
                      ? isEn
                        ? 'Continue to Map Editing & Correction'
                        : '进入地图查看与编辑图斑'
                      : isEn
                        ? 'Open in Map View'
                        : '进入地图查看成果'}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/tasks/${task.id}/stats`)}
                  className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#3F3F46] bg-white border border-[#D0D5DD] hover:bg-[#F7F8FA] rounded transition-colors cursor-pointer"
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>{isEn ? 'View Area Statistics & Export' : '查看面积统计与成果导出'}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 基期自检：拿这份成果做变化分析之前先自检一遍（只提示，不阻断流程） */}
      <section className="bg-white border border-[#E4E7EC] rounded overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E4E7EC] bg-[#FAFAFB] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1B4965]" />
            <h2 className="text-[14px] font-semibold text-[#18181B]">基期自检</h2>
            {gateShowResult && !gateReport && (
              <span className="text-[11px] font-mono-tabular text-[#71717A]">
                · 上次运行 {formatGateTime(gateLastRunAt)}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={qualityGateMutation.isPending}
            onClick={() => qualityGateMutation.mutate()}
            className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] disabled:opacity-50 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
          >
            {qualityGateMutation.isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{qualityGateMutation.isPending ? '自检中…' : '运行自检'}</span>
          </button>
        </div>

        <div className="px-4 py-3 space-y-3">
          <p className="text-[11.5px] leading-relaxed text-[#71717A]">
            检查这份成果能不能作为变化分析的基期。只提示，不改动任何图斑数据。
          </p>

          {qualityGateQuery.isLoading && !gateShowResult && (
            <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>正在读取上次自检记录…</span>
            </div>
          )}

          {qualityGateQuery.isError && !gateShowResult && (
            <p className="text-[11px] text-rose-700">
              读取上次自检结果失败：
              {(qualityGateQuery.error as Error)?.message ?? '请稍后重试。'}
            </p>
          )}

          {!gateShowResult && !qualityGateQuery.isLoading && !qualityGateQuery.isError && (
            <div className="rounded border border-dashed border-[#D0D5DD] bg-[#FAFAFB]/60 px-3 py-2.5 text-[11.5px] leading-relaxed text-[#71717A]">
              还没有跑过这份成果的自检。点右上角「运行自检」，确认它能作为变化分析的基期。
            </div>
          )}

          {gateShowResult && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {(Object.keys(QUALITY_SEVERITY_META) as QualitySeverity[]).map((severity) => {
                  const meta = QUALITY_SEVERITY_META[severity];
                  return (
                    <span
                      key={severity}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.badge}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                      <span>{meta.label}</span>
                      <span className="font-mono-tabular font-semibold">{gateCounts[severity]}</span>
                    </span>
                  );
                })}
              </div>

              <div className="text-[11px] font-mono-tabular text-[#71717A]">
                {gateReport ? (
                  <span>
                    覆盖率 {Math.round((gateReport.summary.coverage_ratio ?? 0) * 100)}% · 加权置信度{' '}
                    {(gateReport.summary.weighted_confidence ?? 0).toFixed(2)}
                  </span>
                ) : (
                  <span>
                    上次运行 {formatGateTime(gateLastRunAt)} · 当前有 {gateOpenIssues.length}{' '}
                    条待处理的自检发现
                  </span>
                )}
              </div>

              {gateFindings.length > 0 ? (
                <ul className="space-y-1.5">
                  {gateFindings.map((finding) => {
                    const meta = QUALITY_SEVERITY_META[finding.severity];
                    return (
                      <li
                        key={finding.key}
                        className="flex items-start gap-2 rounded border border-[#E4E7EC] bg-white px-3 py-2 text-left"
                      >
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px text-[10.5px] font-medium ${meta.badge}`}
                        >
                          {finding.severity !== 'info' && <TriangleAlert className="w-3 h-3" />}
                          <span>{meta.label}</span>
                        </span>
                        <p className="min-w-0 flex-1 whitespace-normal break-words text-[11.5px] leading-relaxed text-[#3F3F46]">
                          {finding.description}
                        </p>
                        {finding.ruleCode && (
                          <span className="shrink-0 font-mono-tabular text-[10px] text-[#A1A1AA]">
                            {finding.ruleCode}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="flex items-center gap-1.5 rounded border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-[11.5px] font-medium text-emerald-800">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{gateReport ? '四条规则均通过' : '当前没有待处理的自检发现'}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* STAGE 1 & STAGE 2 Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 8 cols: Batch Aerial Imagery Upload + Manifest */}
        <section className="lg:col-span-8 bg-white border border-[#E4E7EC] rounded overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E4E7EC] bg-[#FAFAFB] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ImagePlus className="w-4 h-4 text-[#1B4965]" />
              <h2 className="text-[14px] font-semibold text-[#18181B]">
                {isEn ? 'Batch Aerial Imagery' : '批量航拍影像导入与清单'}
              </h2>
              <span className="text-xs font-mono-tabular text-[#71717A]">
                {images.length} / 50
              </span>
            </div>

            {canModifyPipeline && USE_MOCK && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-[#52525B] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allowStandardImages}
                    onChange={(e) => setAllowStandardImages(e.target.checked)}
                    className="accent-[#1B4965]"
                  />
                  <span>
                    {isEn
                      ? 'Allow JPG/PNG in Mock mode'
                      : '允许直接导入 JPG/PNG 航拍图（Mock）'}
                  </span>
                </label>

                <button
                  type="button"
                  disabled={uploadMutation.isPending}
                  onClick={handleLoadDemoBatch}
                  className="h-7 px-2.5 text-xs font-medium text-[#1B4965] border border-[#1B4965]/35 bg-white hover:bg-[#1B4965]/5 rounded transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isEn ? '+ Load 3 Georeferenced GeoTIFFs' : '+ 载入 3 景真实坐标 GeoTIFF'}
                </button>
              </div>
            )}
          </div>

          <div className="p-4 space-y-4">
            {/* Dropzone (shown when task allows uploading) */}
            {canModifyPipeline ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`border border-dashed rounded p-5 transition-colors ${
                  isDragging
                    ? 'border-[#1B4965] bg-[#1B4965]/5'
                    : 'border-[#CBD5E1] bg-[#FAFAFB] hover:border-[#94A3B8]'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={
                    USE_MOCK && allowStandardImages
                      ? '.tif,.tiff,.png,.jpg,.jpeg,.webp'
                      : '.tif,.tiff'
                  }
                  onChange={handleInputChange}
                  className="hidden"
                />

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded bg-white border border-[#E4E7EC] inline-flex items-center justify-center shrink-0 text-[#1B4965]">
                      <Upload className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-[13px] font-medium text-[#18181B]">
                        {isEn
                          ? 'Drag & drop multiple UAV aerial images here, or browse local files'
                          : '拖拽多张无人机航拍影像至此，或点击选择本地文件批量导入'}
                      </div>
                      <p className="text-xs text-[#71717A] mt-0.5 leading-relaxed">
                        {USE_MOCK && allowStandardImages
                          ? isEn
                            ? 'Supports real GeoTIFF (.tif/.tiff from OpenEarthMap / OpenAerialMap — auto-parses CRS & WGS84 bbox via proj4) and DJI UAV JPGs (auto-reads EXIF GPS & altitude), ≤200MB each, max 50 scenes.'
                            : '支持真实 GeoTIFF（OpenEarthMap / OpenAerialMap 等 `.tif/.tiff`，前端自动解析投影坐标系与 WGS84 经纬度范围）及大疆无人机 `.jpg`（自动读取 EXIF GPS 坐标与相对航高），单张 ≤200MB，最多 50 景。'
                          : isEn
                            ? 'Strict GeoTIFF mode: .tif / .tiff with embedded CRS GeoKeys, ≤200MB per file, max 50 scenes per task.'
                            : '严格 GeoTIFF 校验模式：仅接收含坐标系头的 .tif / .tiff 正射影像，单张 ≤200MB，最多 50 景。'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={uploadMutation.isPending}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] disabled:opacity-50 rounded whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {uploadMutation.isPending
                      ? isEn
                        ? 'Uploading...'
                        : '正在导入...'
                      : isEn
                        ? 'Select Batch Files'
                        : '选择批量影像'}
                  </button>
                </div>

                {uploadPercent !== null && (
                  <div className="mt-4 pt-3 border-t border-[#E4E7EC]">
                    <div className="flex items-center justify-between text-xs text-[#52525B] mb-1.5">
                      <span>
                        {isEn ? 'Uploading multipart batch (POST /tasks/{id}/images)...' : '正在批量上传影像并解析空间范围...'}
                      </span>
                      <span className="font-mono-tabular font-medium text-[#18181B]">
                        {uploadPercent}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[#E4E7EC] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#1B4965] transition-all duration-150"
                        style={{ width: `${uploadPercent}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="px-3.5 py-2.5 bg-[#FAFAFB] border border-[#E4E7EC] rounded text-xs text-[#52525B]">
                {task.status === 'inferring'
                  ? isEn
                    ? 'Imagery list is locked while model inference is running.'
                    : '模型推理进行中，影像清单已锁定；如需增删影像请先取消当前推理。'
                  : hasPredictions
                    ? isEn
                      ? 'Source imagery for this survey version (read-only).'
                      : '以下为当前调查版本使用的航拍影像，清单只读。'
                    : isEn
                      ? 'Read-only view (only task owner or admin can upload imagery).'
                      : '当前账号仅可查看影像清单（仅任务创建调查员或管理员可导入影像）。'}
              </div>
            )}

            {/* Partial-success validation error panel */}
            {failedItems.length > 0 && (
              <div className="border border-rose-200 bg-rose-50/60 rounded p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-800">
                    <FileWarning className="w-4 h-4 shrink-0" />
                    <span>
                      {isEn
                        ? `${failedItems.length} file(s) rejected by upload validation`
                        : `${failedItems.length} 个文件未通过校验（其余合法文件已正常入库）`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {failedItems.some((f) => f.file) && (
                      <button
                        type="button"
                        onClick={handleRetryFailed}
                        disabled={uploadMutation.isPending}
                        className="inline-flex items-center gap-1 h-6 px-2 text-[11px] font-medium text-rose-800 bg-white border border-rose-300 rounded hover:bg-rose-50 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>{isEn ? 'Retry Failed' : '重试失败文件'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setFailedItems([])}
                      className="text-[11px] text-rose-700 hover:underline cursor-pointer"
                    >
                      {isEn ? 'Dismiss' : '收起'}
                    </button>
                  </div>
                </div>
                <ul className="space-y-1 text-xs text-rose-800">
                  {failedItems.map((item, idx) => (
                    <li
                      key={`${item.filename}-${idx}`}
                      className="flex flex-wrap items-baseline justify-between gap-2 border-t border-rose-200/70 pt-1"
                    >
                      <span className="font-mono-tabular font-medium">{item.filename}</span>
                      <span className="text-[11.5px]">
                        <span className="font-mono-tabular mr-1.5 text-rose-600">[{item.code}]</span>
                        {item.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Live Esri Satellite Footprint Verification Map */}
            {images.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="inline-flex items-center gap-1.5 font-medium text-[#18181B]">
                    <Globe className="w-3.5 h-3.5 text-[#1B4965]" />
                    <span>
                      {isEn
                        ? 'Satellite Geolocation Verification (WGS84)'
                        : '卫星底图经纬度落位核验（Esri WGS84）'}
                    </span>
                    {focusedImageId && (
                      <button
                        type="button"
                        onClick={() => setFocusedImageId(null)}
                        className="ml-1 text-[11px] font-normal text-[#1B4965] hover:underline cursor-pointer"
                      >
                        {isEn ? 'Fit all scenes' : '查看全部范围'}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-[11.5px] text-[#52525B]">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={showLocatorOverlay}
                        onChange={(e) => setShowLocatorOverlay(e.target.checked)}
                        className="accent-[#1B4965]"
                      />
                      <span>{isEn ? 'Overlay Raster' : '叠加航拍图'}</span>
                    </label>
                    {showLocatorOverlay && (
                      <input
                        type="range"
                        min={15}
                        max={100}
                        value={Math.round(locatorOpacity * 100)}
                        onChange={(e) => setLocatorOpacity(Number(e.target.value) / 100)}
                        className="w-16 accent-[#1B4965] cursor-pointer"
                        aria-label="Raster overlay opacity"
                      />
                    )}
                  </div>
                </div>

                <SceneFootprintMap
                  images={images}
                  previewUrls={previewUrls}
                  focusedImageId={focusedImageId}
                  onSelectImage={(id) => setFocusedImageId(id)}
                  showOverlays={showLocatorOverlay}
                  overlayOpacity={locatorOpacity}
                />
              </div>
            )}

            {/* Radiometric normalization: aligns grayscale to a reference period and rewrites the basemap */}
            <div className="border border-[#E4E7EC] rounded p-3.5 bg-[#FAFAFB]/60 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#18181B]">
                  <Layers className="w-3.5 h-3.5 text-[#1B4965]" />
                  <span>{isEn ? 'Radiometric Normalization' : '辐射归一化'}</span>
                </div>
                <span className="text-[10.5px] px-1.5 py-px rounded border border-amber-200 bg-amber-50 text-amber-700">
                  {isEn ? 'Rewrites basemap' : '会重写底图'}
                </span>
              </div>
              <p className="text-[11.5px] text-[#71717A] leading-relaxed">
                {isEn
                  ? 'Aligns this period’s grayscale distribution to a reference period, removing brightness differences caused by imaging conditions. Only use it when two periods must be compared; it rewrites the basemap.'
                  : '把本期影像的灰度分布对齐到参考期，消除成像亮度差异；只应在需要双期对比时使用，会重写底图。'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[#3F3F46]">
                  <span>{isEn ? 'Reference period' : '参考期'}</span>
                  <select
                    value={harmonizeReferenceId}
                    onChange={(e) => setHarmonizeReferenceId(e.target.value)}
                    disabled={harmonizeMutation.isPending || Boolean(harmonizeLockedReason)}
                    className="h-7 max-w-[220px] rounded border border-[#D0D5DD] bg-white px-1.5 text-[11.5px] cursor-pointer disabled:cursor-not-allowed disabled:bg-[#F4F4F5]"
                    aria-label={isEn ? 'Reference period task' : '参考期任务'}
                  >
                    <option value="">
                      {referenceTasksQuery.isLoading
                        ? isEn
                          ? 'Loading tasks…'
                          : '正在加载任务…'
                        : isEn
                          ? 'Select a reference task'
                          : '请选择参考期任务'}
                    </option>
                    {referenceTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    if (harmonizeReferenceId) harmonizeMutation.mutate(harmonizeReferenceId);
                  }}
                  disabled={
                    Boolean(harmonizeLockedReason) ||
                    harmonizeMutation.isPending ||
                    !harmonizeReferenceId ||
                    images.length === 0
                  }
                  className="inline-flex items-center gap-1 h-7 px-3 rounded bg-[#1B4965] text-white text-[11.5px] font-medium hover:bg-[#14364B] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {harmonizeMutation.isPending ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  <span>
                    {harmonizeMutation.isPending
                      ? isEn
                        ? 'Normalizing…'
                        : '正在归一化…'
                      : isEn
                        ? 'Start Normalization'
                        : '开始归一化'}
                  </span>
                </button>
                {harmonizeMutation.isPending && (
                  <span className="text-[11.5px] text-[#52525B]">
                    {isEn
                      ? 'Rewriting grayscale, keep this page open…'
                      : '正在重写本期影像灰度分布，请勿关闭页面…'}
                  </span>
                )}
              </div>
              {harmonizeLockedReason && (
                <p className="text-[11px] text-amber-700">{harmonizeLockedReason}</p>
              )}
              {!harmonizeLockedReason && images.length === 0 && (
                <p className="text-[11px] text-[#71717A]">
                  {isEn
                    ? 'Upload this period’s imagery before normalizing.'
                    : '本期还没有影像，请先上传后再归一化。'}
                </p>
              )}
              {!harmonizeLockedReason &&
                images.length > 0 &&
                referenceTasks.length === 0 &&
                !referenceTasksQuery.isLoading && (
                  <p className="text-[11px] text-[#71717A]">
                    {isEn
                      ? 'No other task is available as a reference period.'
                      : '暂无可作为参考期的其他任务：请先新建一期任务并上传参考影像。'}
                  </p>
                )}
              {harmonizeMutation.data && !harmonizeMutation.isPending && (
                <p className="text-[11.5px] text-emerald-700 font-medium">
                  {isEn
                    ? `Gain ${harmonizeMutation.data.gain.toFixed(2)} · Reference ${harmonizeReferenceName}`
                    : `增益比 ${harmonizeMutation.data.gain.toFixed(2)} · 参考期 ${harmonizeReferenceName}`}
                </p>
              )}
            </div>

            {/* Uploaded Imagery Manifest Table */}
            {images.length === 0 ? (
              <div className="py-8 text-center border border-[#F1F3F5] rounded bg-[#FAFAFB]/50">
                <div className="text-xs font-medium text-[#52525B]">
                  {isEn ? 'No aerial imagery imported yet' : '尚未导入任何航拍影像'}
                </div>
                <p className="text-[11.5px] text-[#71717A] mt-1">
                  {isEn
                    ? 'Import one or more georeferenced GeoTIFFs (OpenEarthMap / OpenAerialMap) or UAV photos above.'
                    : '请先批量导入带地理坐标的 GeoTIFF（OpenEarthMap / OpenAerialMap）或无人机航拍图。'}
                </p>
              </div>
            ) : (
              <div className="border border-[#E4E7EC] rounded overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="min-w-full border-collapse text-left">
                    <thead>
                      <tr className="bg-[#FAFAFB] border-b border-[#E4E7EC] text-[11.5px] font-medium text-[#52525B]">
                        {canModifyPipeline && (
                          <th className="py-2 pl-3 pr-2 w-8">
                            <input
                              type="checkbox"
                              checked={
                                images.length > 0 && selectedImageIds.length === images.length
                              }
                              onChange={toggleSelectAllImages}
                              aria-label="Select all scenes"
                              className="accent-[#1B4965] cursor-pointer"
                            />
                          </th>
                        )}
                        <th className="py-2 px-3">{isEn ? 'Scene & WGS84 Center' : '影像文件与经纬度'}</th>
                        <th className="py-2 px-3 whitespace-nowrap">
                          {isEn ? 'Dimensions / GSD' : '尺寸 / 分辨率'}
                        </th>
                        <th className="py-2 px-3 whitespace-nowrap">
                          {isEn ? 'CRS / Georef' : '坐标系 / 定位来源'}
                        </th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">
                          {isEn ? 'Patches' : '切片数'}
                        </th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">
                          {isEn ? 'Size' : '大小'}
                        </th>
                        <th className="py-2 pl-2 pr-3 w-16 text-right">
                          {isEn ? 'Actions' : '操作'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F3F5] text-xs">
                      {images.map((img) => {
                        const checked = selectedImageIds.includes(img.id);
                        const isFocused = focusedImageId === img.id;
                        const centerLng = (img.bbox[0] + img.bbox[2]) / 2;
                        const centerLat = (img.bbox[1] + img.bbox[3]) / 2;
                        const geoLabel =
                          img.geo_source === 'geotiff'
                            ? isEn
                              ? 'GeoTIFF CRS'
                              : 'GeoTIFF 真实坐标'
                            : img.geo_source === 'exif_gps'
                              ? 'EXIF GPS'
                              : USE_MOCK
                                ? isEn
                                  ? 'Demo Grid'
                                  : '演示测区坐标'
                                : isEn
                                  ? 'Server GeoTIFF'
                                  : '服务端解析';
                        const geoTone =
                          img.geo_source === 'geotiff'
                            ? 'text-emerald-700'
                            : img.geo_source === 'exif_gps'
                              ? 'text-sky-700'
                              : 'text-[#71717A]';

                        return (
                          <tr
                            key={img.id}
                            className={`transition-colors ${
                              isFocused ? 'bg-[#1B4965]/[0.05]' : 'hover:bg-[#FAFAFB]'
                            }`}
                          >
                            {canModifyPipeline && (
                              <td className="py-2.5 pl-3 pr-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleImageSelect(img.id)}
                                  className="accent-[#1B4965] cursor-pointer"
                                />
                              </td>
                            )}
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2.5">
                                <div className="w-12 h-9 rounded border border-[#E4E7EC] bg-[#0F172A] overflow-hidden shrink-0">
                                  {previewUrls[img.id] && (
                                    <img
                                      src={previewUrls[img.id]}
                                      alt={img.filename}
                                      className="w-full h-full object-cover"
                                    />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="font-medium text-[#18181B] truncate max-w-[230px]">
                                    {img.filename}
                                  </div>
                                  <div className="text-[11px] font-mono-tabular text-[#71717A] mt-0.5">
                                    {centerLng.toFixed(5)}°E, {centerLat.toFixed(5)}°N
                                  </div>
                                  {img.harmonized && (
                                    <div className="mt-0.5 inline-flex items-center gap-1.5">
                                      <span
                                        className="px-1 py-px rounded border border-emerald-200 bg-emerald-50 text-[10.5px] text-emerald-700"
                                        title={
                                          img.mean_luma !== undefined && img.mean_luma !== null
                                            ? `mean_luma ${img.mean_luma.toFixed(2)}`
                                            : undefined
                                        }
                                      >
                                        {isEn ? 'Normalized' : '已归一化'}
                                      </span>
                                      {img.radiometry_method && (
                                        <span className="text-[10.5px] text-[#71717A] font-mono-tabular">
                                          {img.radiometry_method}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular text-[#3F3F46] whitespace-nowrap">
                              <div>
                                {img.width} × {img.height}
                              </div>
                              <div className="text-[11px] text-[#71717A]">
                                {formatImageResolution(img.resolution_m)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="font-mono-tabular text-[#3F3F46]">{img.crs}</div>
                              <div
                                className={`text-[11px] font-medium mt-0.5 ${geoTone}`}
                                title={img.geo_note}
                              >
                                {geoLabel}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-tabular text-[#18181B] whitespace-nowrap">
                              {img.patches_count}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-tabular text-[#52525B] whitespace-nowrap">
                              {formatBytes(img.size_bytes)}
                            </td>
                            <td className="py-2.5 pl-2 pr-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFocusedImageId(isFocused ? null : img.id)
                                  }
                                  className={`transition-colors cursor-pointer ${
                                    isFocused
                                      ? 'text-[#1B4965]'
                                      : 'text-[#71717A] hover:text-[#1B4965]'
                                  }`}
                                  title={isEn ? 'Locate on satellite map' : '在卫星图上定位'}
                                >
                                  <Crosshair className="w-3.5 h-3.5" />
                                </button>
                                {canModifyPipeline && (
                                  <button
                                    type="button"
                                    disabled={deleteImageMutation.isPending}
                                    onClick={() => deleteImageMutation.mutate(img.id)}
                                    className="text-[#71717A] hover:text-rose-700 transition-colors cursor-pointer"
                                    title={isEn ? 'Remove image' : '移除影像'}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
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
        </section>

        {/* Right 4 cols: Model Prediction Dispatch & Live Progress Monitor */}
        <section className="lg:col-span-4 bg-white border border-[#E4E7EC] rounded overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E4E7EC] bg-[#FAFAFB] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#1B4965]" />
              <h2 className="text-[14px] font-semibold text-[#18181B]">
                {isEn ? 'Model Prediction' : '模型预测与推理监控'}
              </h2>
            </div>
            <span className="text-[11px] font-mono-tabular text-[#71717A]">
              {USE_MOCK ? 'Mock Engine' : 'Live API'}
            </span>
          </div>

          <div className="p-4 space-y-4">
            {/* Live Progress View when inferring */}
            {task.status === 'inferring' ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-amber-700">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{isEn ? 'Running segmentation...' : '模型切片推理中...'}</span>
                  </div>
                  <span className="text-sm font-mono-tabular font-semibold text-[#18181B]">
                    {activeProgress?.percent ?? 0}%
                  </span>
                </div>

                <div className="h-2 w-full bg-[#E4E7EC] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#1B4965] transition-all duration-300"
                    style={{ width: `${activeProgress?.percent ?? 0}%` }}
                  />
                </div>

                <dl className="grid grid-cols-2 gap-3 text-xs pt-1">
                  <div>
                    <dt className="text-[#71717A]">{isEn ? 'Patches' : '已完成切片'}</dt>
                    <dd className="mt-0.5 font-mono-tabular font-medium text-[#18181B]">
                      {activeProgress?.patches_done ?? 0} / {activeProgress?.patches_total ?? 0}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[#71717A]">{isEn ? 'Est. Remaining' : '预计剩余时间'}</dt>
                    <dd className="mt-0.5 font-mono-tabular font-medium text-[#18181B]">
                      {formatEta(activeProgress?.eta_seconds ?? null)}
                    </dd>
                  </div>
                </dl>

                {/* Per-image inference breakdown */}
                {activeProgress && activeProgress.images.length > 0 && (
                  <div className="border-t border-[#F1F3F5] pt-3 space-y-2">
                    <div className="text-[11.5px] font-medium text-[#52525B]">
                      {isEn ? 'Per-Scene Progress' : '各景影像预测进度'}
                    </div>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {activeProgress.images.map((item, idx) => {
                        const imgMeta = images.find((i) => i.id === item.image_id);
                        return (
                          <div
                            key={item.inference_id}
                            className="flex items-center justify-between gap-2 text-xs py-1"
                          >
                            <span className="truncate text-[#3F3F46]">
                              {imgMeta?.filename ?? `Scene #${idx + 1}`}
                            </span>
                            <span className="font-mono-tabular text-[11px] shrink-0 text-[#52525B]">
                              {item.status === 'succeeded' ? (
                                <span className="text-emerald-700">✓ {item.patches_total}</span>
                              ) : item.status === 'running' ? (
                                <span className="text-amber-700">
                                  {item.patches_done}/{item.patches_total}
                                </span>
                              ) : (
                                <span className="text-[#A1A1AA]">
                                  {isEn ? 'queued' : '排队中'}
                                </span>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {canCancelActiveInference && (
                  <button
                    type="button"
                    disabled={cancelInferenceMutation.isPending}
                    onClick={() => cancelInferenceMutation.mutate()}
                    className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-rose-700 bg-white border border-rose-300 hover:bg-rose-50 rounded transition-colors cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>
                      {cancelInferenceMutation.isPending
                        ? isEn
                          ? 'Cancelling...'
                          : '正在取消...'
                        : isEn
                          ? 'Cancel Inference'
                          : '取消推理并回退'}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              /* Dispatch / Failed / Completed Model Panel */
              <div className="space-y-4">
                {task.status === 'failed' && (
                  <div className="p-3 rounded bg-rose-50/70 border border-rose-200 text-xs text-rose-800 space-y-1">
                    <div className="font-semibold inline-flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" />
                      <span>{isEn ? 'Previous inference failed' : '上次模型预测异常'}</span>
                    </div>
                    <p className="leading-relaxed">
                      {activeProgress?.error ??
                        (isEn
                          ? 'Please verify imagery CRS / integrity and retry prediction.'
                          : '请检查航拍影像坐标系和文件完整性后重试预测。')}
                    </p>
                  </div>
                )}

                {hasPredictions && (
                  <div className="p-3 rounded bg-emerald-50/60 border border-emerald-200/80 text-xs text-emerald-800 flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                    <div className="leading-relaxed">
                      {isEn
                        ? `Survey workspace v${task.current_version} is ready. Open the map to view parcels.`
                        : `图斑工作区已就绪（当前版本 v${task.current_version}），可进入地图查看成果。`}
                    </div>
                  </div>
                )}

                <div className="space-y-3 text-xs">
                  {canStartInference(task) && <div className="space-y-1.5">
                    {modelCatalog ? <label htmlFor="prediction-model" className="block font-medium text-[#52525B]">
                      {isEn ? 'Model for the next prediction' : '下次预测使用的模型'}
                    </label> : <p className="font-medium text-[#52525B]">{isEn ? 'Model for the next prediction' : '下次预测使用的模型'}</p>}
                    {USE_MOCK ? <p className="text-[#52525B]">{isEn ? 'Demo inference' : '演示推理'}</p>
                      : nextModel ? <>
                        {modelCatalog ? <select id="prediction-model"
                          className="min-h-8 w-full rounded border border-[#D0D5DD] bg-white px-2 text-[#18181B] focus:outline-2 focus:outline-[#1B4965] disabled:opacity-60"
                          value={chosenModel?.id ?? ''} disabled={!chosenModel || !canModifyPipeline || startInferenceMutation.isPending}
                          onChange={(event) => setModelChoice({ taskId: task.id, modelId: event.target.value })}>
                          {!chosenModel && <option value="">{isEn ? 'No model available' : '暂无可用模型'}</option>}
                          {modelCatalog.map((row) => <option key={row.id} value={row.id} disabled={!row.available}>
                            {row.name}{!row.available && (isEn ? ' (unavailable)' : '（暂不可用）')}
                          </option>)}
                        </select> : <p className="break-words font-semibold text-[#18181B]">{nextModel.model}</p>}
                        {!modelCatalog && nextModel.model_variant !== 'hrnet' && <p className="text-[#52525B]">
                          {nextModel.model_variant === 'pixel' ? (isEn ? 'Pixel-rule classification' : '像素规则分类')
                            : (isEn ? 'Simulated inference' : '模拟推理')}
                        </p>}
                        {modelUnavailable && <p role="alert" className="text-rose-700">
                          {isEn ? 'No prediction model is ready.' : '模型尚未就绪。'}
                          <button type="button" className="ml-2 underline" onClick={() => void modelQuery.refetch()}>{isEn ? 'Check again' : '重新检查'}</button>
                        </p>}
                        {modelReference?.startsWith('https://') && <a className="font-medium text-[#1B4965] underline" href={modelReference} target="_blank" rel="noreferrer">
                          {isEn ? 'Research reference' : '研究来源'}
                        </a>}
                      </> : <p role="status" className="text-[#52525B]">{checkingModel
                        ? (isEn ? 'Checking inference model…' : '正在读取推理模型…')
                        : (isEn ? 'Model status is unavailable. Prediction uses the server configuration.' : '暂时无法读取模型状态。预测使用服务端配置。')}
                      </p>}
                  </div>}

                  <div className="pt-2.5 border-t border-[#F1F3F5] space-y-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between text-[#52525B]">
                      <span>{isEn ? 'Inference Scope' : '预测影像范围'}</span>
                      <span className="font-mono-tabular font-medium text-[#18181B]">
                        {selectedImageIds.length > 0
                          ? isEn
                            ? `${selectedImageIds.length} selected`
                            : `已勾选 ${selectedImageIds.length} 景`
                          : isEn
                            ? `All ${images.length} scenes`
                            : `全部 ${images.length} 景`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[#52525B]">
                      <span>{isEn ? 'Estimated Patches' : '预计切片总数'}</span>
                      <span className="font-mono-tabular font-medium text-[#18181B]">
                        {selectedPatchesTotal}
                      </span>
                    </div>
                  </div>
                </div>

                {canModifyPipeline && (
                  <button
                    type="button"
                    disabled={
                      images.length === 0 ||
                      !canStartInference(task) ||
                      checkingModel || modelUnavailable ||
                      startInferenceMutation.isPending || manual.isPending
                    }
                    onClick={() => startInferenceMutation.mutate()}
                    className="w-full h-9 px-4 inline-flex items-center justify-center gap-2 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] disabled:opacity-45 disabled:cursor-not-allowed rounded transition-colors cursor-pointer"
                  >
                    {startInferenceMutation.isPending ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {task.status === 'failed'
                        ? isEn
                          ? 'Retry Model Prediction'
                          : '重试模型预测'
                        : isEn
                          ? 'Run Model Prediction'
                          : '启动模型预测生成预测图'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Collapsible Reserved Backend API Contract & Recommended Georeferenced Datasets */}
      <details className="bg-white border border-[#E4E7EC] rounded group">
        <summary className="px-4 py-2.5 text-xs font-medium text-[#52525B] flex items-center justify-between cursor-pointer select-none hover:text-[#18181B]">
          <span>
            {isEn
              ? 'Backend Model API Contract & Recommended Georeferenced Datasets (OpenEarthMap / OpenAerialMap)'
              : '后端模型接口契约与带地理坐标航拍数据集规范（OpenEarthMap + OpenAerialMap）'}
          </span>
          <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
        </summary>
        <div className="px-4 pb-4 pt-3 border-t border-[#F1F3F5] text-xs space-y-4 text-[#52525B]">
          {/* Recommended Georeferenced Datasets */}
          <div className="space-y-2">
            <div className="font-semibold text-[#18181B]">
              {isEn
                ? 'Recommended Georeferenced Aerial Datasets (Direct GeoTIFF Map Alignment)'
                : '推荐选用的两套带地理坐标开源航拍数据集（供后端下载与模型推理）'}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3 rounded bg-[#FAFAFB] border border-[#E4E7EC] space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#18181B]">
                    1. OpenEarthMap (OEM)
                  </span>
                  <span className="font-mono-tabular text-[11px] text-emerald-700">
                    open-earth-map.org
                  </span>
                </div>
                <p className="text-[11.5px] leading-relaxed">
                  {isEn
                    ? '5,000 sub-meter (0.25–0.5m) georeferenced GeoTIFF tiles across 97 regions with native projected CRS (UTM / local grid) + 8-class land-cover labels.'
                    : '5,000 景 0.25–0.5m 高分航拍/亚米 GeoTIFF（自带原生投影 CRS 与仿射矩阵），涵盖全球 97 个城乡区域与 8 类地表标注，适合模型评估与地图精准对齐。'}
                </p>
                <div className="text-[11px] font-mono-tabular text-[#71717A] pt-1 border-t border-[#E4E7EC]">
                  OEM→LAI-LCS: Bareland→5 · Rangeland/Tree→6 · Developed/Road→3 · Water→4 · Agriculture→7 · Building→2
                </div>
              </div>

              <div className="p-3 rounded bg-[#FAFAFB] border border-[#E4E7EC] space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#18181B]">
                    2. OpenAerialMap (OAM)
                  </span>
                  <span className="font-mono-tabular text-[11px] text-sky-700">
                    map.openaerialmap.org
                  </span>
                </div>
                <p className="text-[11.5px] leading-relaxed">
                  {isEn
                    ? 'Open-licensed real UAV orthomosaic GeoTIFF / COG imagery worldwide. Ideal for end-to-end inference: upload GeoTIFF → model segmentation → affine pixel-to-WGS84 GeoJSON.'
                    : '全球开放的真实无人机正射拼接 GeoTIFF / COG 图库，可按地区检索下载。最适合全流程业务演示：导入真机正射图 → 自研模型切片推理 → 仿射变换转 WGS84 矢量。'}
                </p>
                <div className="text-[11px] font-mono-tabular text-[#71717A] pt-1 border-t border-[#E4E7EC]">
                  GeoJSON: EPSG:4326 · Area: WGS84 ellipsoid
                </div>
              </div>
            </div>
          </div>

          {/* Reserved API Endpoints */}
          <div className="space-y-2 pt-2 border-t border-[#F1F3F5]">
            <p className="leading-relaxed">
              {isEn
                ? 'Set VITE_USE_MOCK=false in .env to switch directly from the Mock engine to your FastAPI + segmentation model backend without modifying page components:'
                : '接入自研模型后端时无需改动前端页面，设置 VITE_USE_MOCK=false 即可按以下契约路径（定义于 src/api/endpoints.ts）直接联调：'}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono-tabular text-[11.5px]">
              {[
                ['POST', '/api/v1/tasks/{id}/images', 'multipart/form-data (files[]) → 解析 GeoTIFF CRS / bbox 返回 { uploaded, failed }'],
                ['GET', '/api/v1/tasks/{id}/images', '获取任务影像列表及 preview_url / WGS84 bbox'],
                ['DELETE', '/api/v1/images/{id}', '删除指定航拍影像并重算任务 bbox'],
                ['GET', '/api/v1/inference/model', '{ default_model_id, models }'],
                ['POST', '/api/v1/tasks/{id}/infer', '{ model, image_ids } → 202 { inference_ids, patches_total }'],
                ['GET / WS', '/api/v1/tasks/{id}/progress', '轮询或 WebSocket 推送 percent / patches_done / images[]'],
                ['POST', '/api/v1/tasks/{id}/cancel', '中止进行中的推理任务并回退至 uploading'],
              ].map(([method, path, note]) => (
                <div
                  key={path}
                  className="px-3 py-2 rounded bg-[#FAFAFB] border border-[#E4E7EC] flex flex-col gap-0.5"
                >
                  <div className="flex items-center gap-2 text-[#18181B]">
                    <span className="font-semibold text-[#1B4965]">{method}</span>
                    <span>{path}</span>
                  </div>
                  <span className="text-[11px] font-sans text-[#71717A]">{note}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
