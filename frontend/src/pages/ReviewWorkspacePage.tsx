import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  History,
  Keyboard,
  Layers,
  LogOut,
  MapPin,
  Maximize2,
  MessageSquareWarning,
  Minus,
  MoreHorizontal,
  Plus,
  Quote,
  Undo2,
  XCircle,
} from 'lucide-react';
import {
  exportApi,
  imagesApi,
  issuesApi,
  polygonsApi,
  statsApi,
  tasksApi,
  versionsApi,
  USE_MOCK,
} from '../api/endpoints';
import { DEMO_USERS } from '../api/mockServer';
import {
  ALL_CLASS_IDS,
  CHANGE_TYPE_LABELS,
  LAND_COVER_CLASSES,
  LAND_COVER_MAP,
  TASK_STATUS_META,
  canReviewTask,
  canViewTaskPolygons,
} from '../constants/landCover';
import {
  ApiError,
  type BBox,
  type ClassId,
  type PolygonFeature,
  type ReviewIssue,
} from '../types/api';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import { useUiStore } from '../stores/uiStore';
import { BrandLogo } from '../components/BrandLogo';
import { ThemeLangControls } from '../components/ThemeLangControls';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import {
  BASEMAP_OPTIONS,
  GisMapCanvas,
  type BasemapId,
  type MapCommandHandle,
} from '../components/map/GisMapCanvas';
import { MiniStatsChart } from '../components/map/MiniStatsChart';
import { PrecisionSlider } from '../components/map/PrecisionSlider';

const DEFAULT_FALLBACK_BBOX: BBox = [120.049, 30.268, 120.064, 30.278];

const QUICK_REJECT_TEMPLATES = [
  '存在低置信度误判地块尚未人工修正',
  '建筑或道路边界与航拍正射影像存在明显偏移',
  '部分图斑地物类别错判，请核对底图后重提',
  '水体/林缘边界存在漏标或多余碎斑',
];

const QC_CHECKLIST_ITEMS = [
  { id: 'boundary', label: '边界贴合度：建筑、道路、水体轮廓与航拍底图一致' },
  { id: 'lowconf', label: '低置信度抽查：已逐项核对置信度低于 50% 的图斑' },
  { id: 'stats', label: '面积分布合理：7 类地表占比与测区实地特征相符' },
] as const;

/** 快捷键说明面板的数据：两列（按键 / 作用），与 useKeyboardShortcuts 的绑定保持一一对应。 */
const SHORTCUT_ROWS: readonly { keys: readonly string[]; description: string }[] = [
  { keys: ['j'], description: '下一条：在「重点抽查清单」中下移选中图斑，到末尾停住（不循环）' },
  { keys: ['k'], description: '上一条：在「重点抽查清单」中上移选中图斑，到开头停住（不循环）' },
  { keys: ['a'], description: '审核通过：展开现有「通过并归档」确认，再按一次 a 执行确认归档' },
  { keys: ['r'], description: '驳回：走现有驳回流程；尚未填写审核意见时会自动定位到意见框' },
  { keys: ['f'], description: '聚焦「审核问题」面板，并选中第一条问题' },
  {
    keys: ['1–7'],
    description:
      '把选中图斑改为对应 class_id（1 背景 · 2 建筑 · 3 道路 · 4 水体 · 5 裸地 · 6 植被 · 7 农田）',
  },
  { keys: ['?'], description: '打开 / 关闭本快捷键说明' },
  { keys: ['Esc'], description: '关闭快捷键说明' },
];

function formatTimeFull(iso: string | null): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

function formatTimeShort(iso: string): string {
  return iso.slice(5, 16).replace('T', ' ');
}

function resolveUserDisplay(username?: string | null, fallbackName?: string | null): string {
  if (!username) return fallbackName ?? '—';
  const found = DEMO_USERS.find((u) => u.username === username);
  if (found?.display_name) return `${found.display_name} (${username})`;
  return fallbackName ? `${fallbackName} (${username})` : username;
}

const SURVEYOR_EDIT_TYPES = new Set(['create', 'update', 'delete', 'restore']);

/* ------------------------------------------------------------------ */
/* 图斑级审核问题：人工问题 / 基期自检分开呈现（契约 §4.10）            */
/* ------------------------------------------------------------------ */

const ISSUE_CATEGORY_LABELS: Record<string, string> = {
  wrong_class: '类别有误',
  boundary: '边界问题',
  missing: '漏画',
  extra: '多画',
  other: '其他',
};

const ISSUE_STATUS_META: Record<ReviewIssue['status'], { label: string; cls: string }> = {
  open: { label: '待整改', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  fixed: { label: '待复核', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  resolved: { label: '已解决', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  cancelled: { label: '已取消', cls: 'bg-zinc-100 text-zinc-500 border-zinc-200' },
};

const ISSUE_SEVERITY_META: Record<'info' | 'warning' | 'severe', { label: string; cls: string }> = {
  info: { label: '提示', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  warning: { label: '警告', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  severe: { label: '严重', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

function centroidOfFeature(feature: PolygonFeature | null | undefined): [number, number] | null {
  if (!feature) return null;
  const ring = feature.geometry.coordinates?.[0]?.[0] as [number, number][] | undefined;
  if (!ring || ring.length === 0) return null;
  let lng = 0;
  let lat = 0;
  for (const [x, y] of ring) {
    lng += x;
    lat += y;
  }
  return [lng / ring.length, lat / ring.length];
}

/** 自检条目的置信度：无锚定图斑（如占比类规则）时后端返回 null。 */
function issueConfidenceText(confidence: number | null | undefined): string {
  return confidence === null || confidence === undefined
    ? '人工图斑'
    : `置信度 ${(confidence * 100).toFixed(0)}%`;
}

interface WorkspaceIssuesPanelProps {
  taskId: string;
  selectedFeature?: PolygonFeature | null;
  cursorLngLat?: [number, number] | null;
  onLocate: (issue: ReviewIssue) => void;
}

/**
 * 审核工作台的「审核问题」面板（内联实现，替代通用 ReviewIssuesPanel）：
 * - 人工问题保留原有提交 / 确认解决 / 退回 / 取消流程；
 * - 基期自检条目只作为建议：显示来源、severity、rule_code，提供「忽略此条」，不出现整改/退回按钮。
 */
function WorkspaceIssuesPanel({
  taskId,
  selectedFeature,
  cursorLngLat,
  onLocate,
}: WorkspaceIssuesPanelProps) {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);

  const issuesQuery = useQuery({
    queryKey: ['issues', taskId],
    queryFn: () => issuesApi.list(taskId),
    enabled: Boolean(taskId),
    refetchInterval: 15_000,
  });
  const issues = issuesQuery.data ?? [];
  const manualIssues = issues.filter((issue) => issue.source !== 'quality_gate');
  const qualityIssues = issues.filter((issue) => issue.source === 'quality_gate');
  const unresolved = issues.filter((issue) => issue.status === 'open' || issue.status === 'fixed').length;
  // f 键聚焦问题面板时优先落到列表里真正“第一条”问题卡片上（人工问题渲染在前）
  const firstIssueId = manualIssues[0]?.id ?? qualityIssues[0]?.id ?? null;

  const [category, setCategory] = useState('wrong_class');
  const [comment, setComment] = useState('');
  const [blocking, setBlocking] = useState(true);

  // 记住鼠标最后停留的位置：用户把鼠标从地图移到“提交”按钮时位置不会丢
  const lastPointRef = useRef<[number, number] | null>(null);
  if (cursorLngLat) {
    lastPointRef.current = cursorLngLat;
  }

  const createMutation = useMutation({
    mutationFn: () => {
      const point = centroidOfFeature(selectedFeature) ?? lastPointRef.current;
      if (!point) {
        throw new Error('请先在地图上点选一个图斑，或把鼠标移到问题位置再回来提交');
      }
      return issuesApi.create(taskId, {
        feature_id: selectedFeature?.id ?? null,
        point,
        category,
        comment: comment.trim(),
        blocking,
      });
    },
    onSuccess: () => {
      setComment('');
      void queryClient.invalidateQueries({ queryKey: ['issues', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['issueCounts', taskId] });
      pushToast('success', '审核问题已提交', '调查员将在编辑器里看到定位点');
    },
    onError: (err) => {
      pushToast('error', '提交失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (vars: { id: string; action: 'confirm' | 'return' }) =>
      issuesApi.resolve(vars.id, vars.action),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['issues', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['issueCounts', taskId] });
      pushToast('success', vars.action === 'confirm' ? '问题已解决' : '已退回整改');
    },
    onError: (err) => {
      pushToast('error', '操作失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (issueId: string) => issuesApi.cancel(issueId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['issues', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['issueCounts', taskId] });
      pushToast('success', '问题已取消');
    },
    onError: (err) => {
      pushToast('error', '操作失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const ignoreMutation = useMutation({
    mutationFn: (issueId: string) => issuesApi.cancel(issueId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['issues', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['issueCounts', taskId] });
      pushToast('success', '已忽略该自检条目', '该条建议复核不再作为待处理问题');
    },
    onError: (err) => {
      pushToast('error', '操作失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const anchorDesc = (issue: ReviewIssue) =>
    issue.feature_id
      ? `图斑 ${issue.feature_id.slice(0, 8)}… · v${issue.version}`
      : `地图定位 · v${issue.version}`;

  const renderIssue = (issue: ReviewIssue) => {
    const isSelfCheck = issue.source === 'quality_gate';
    const severity = issue.severity ?? 'info';
    const severityMeta = ISSUE_SEVERITY_META[severity];
    const statusMeta = ISSUE_STATUS_META[issue.status];
    const showIgnore = isSelfCheck && (issue.status === 'open' || issue.status === 'fixed');

    return (
      <div
        key={issue.id}
        data-review-issue={issue.id}
        tabIndex={issue.id === firstIssueId ? -1 : undefined}
        className="rounded border border-[#E4E7EC] bg-white p-2.5 space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] border ${
                isSelfCheck
                  ? 'bg-zinc-100 text-zinc-600 border-zinc-200'
                  : 'bg-[#EAF1F5] text-[#1B4965] border-[#C9D8E2]'
              }`}
            >
              {isSelfCheck ? '自检' : '人工'}
            </span>
            {isSelfCheck ? (
              <>
                <span className={`px-1.5 py-0.5 rounded text-[10px] border ${severityMeta.cls}`}>
                  {severityMeta.label}
                </span>
                {issue.rule_code && (
                  <span className="font-mono-tabular text-[10px] text-[#71717A]">{issue.rule_code}</span>
                )}
              </>
            ) : (
              <>
                <span className="text-[11px] font-medium text-[#18181B]">
                  {ISSUE_CATEGORY_LABELS[issue.category] ?? issue.category}
                </span>
                {issue.blocking && (
                  <span className="text-[10px] text-rose-600">阻断</span>
                )}
              </>
            )}
          </div>
          <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] border ${statusMeta.cls}`}>
            {statusMeta.label}
          </span>
        </div>

        <div className="text-[11px] text-[#3F3F46] leading-snug break-words">{issue.comment}</div>

        {issue.fix_note && (
          <div className="text-[10.5px] text-[#64748B] leading-snug">
            整改：{issue.fix_note}（v{issue.fixed_version}）
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tabular text-[#A1A1AA]">
          <span>{anchorDesc(issue)}</span>
          <span className="truncate">
            {isSelfCheck ? `${issueConfidenceText(issue.confidence)} · 基期自检` : issue.raised_by.username}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => onLocate(issue)}
            className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#1B4965] bg-white border border-[#1B4965]/30 rounded hover:bg-[#1B4965]/6 cursor-pointer"
          >
            <MapPin className="w-3 h-3" />
            <span>定位</span>
          </button>
          {isSelfCheck ? (
            showIgnore && (
              <button
                type="button"
                disabled={ignoreMutation.isPending}
                onClick={() => ignoreMutation.mutate(issue.id)}
                className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-[#52525B] bg-white border border-[#D0D5DD] rounded hover:bg-[#F1F3F5] disabled:opacity-50 cursor-pointer"
              >
                <XCircle className="w-3 h-3" />
                <span>忽略此条</span>
              </button>
            )
          ) : (
            <>
              {issue.status === 'fixed' && (
                <>
                  <button
                    type="button"
                    disabled={resolveMutation.isPending}
                    onClick={() => resolveMutation.mutate({ id: issue.id, action: 'confirm' })}
                    className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>确认解决</span>
                  </button>
                  <button
                    type="button"
                    disabled={resolveMutation.isPending}
                    onClick={() => resolveMutation.mutate({ id: issue.id, action: 'return' })}
                    className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#B45309] bg-amber-50 border border-amber-300 rounded hover:bg-amber-100 cursor-pointer"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>退回</span>
                  </button>
                </>
              )}
              {(issue.status === 'open' || issue.status === 'fixed') && (
                <button
                  type="button"
                  disabled={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(issue.id)}
                  className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-[#52525B] bg-white border border-[#D0D5DD] rounded hover:bg-[#F1F3F5] cursor-pointer"
                >
                  <XCircle className="w-3 h-3" />
                  <span>取消</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="text-[11px] font-semibold text-[#18181B]">
          审核问题
          {unresolved > 0 && (
            <span className="ml-1.5 text-rose-700 font-mono-tabular">{unresolved} 未解决</span>
          )}
        </div>
        <div className="text-[10px] font-mono-tabular text-[#71717A]">
          人工 {manualIssues.length} · 自检 {qualityIssues.length}
        </div>
      </div>

      <div className="p-2.5 rounded border border-[#E4E7EC] bg-[#F8FAFC] space-y-2">
        <div className="text-[10.5px] text-[#64748B]">
          定位点：
          {selectedFeature
            ? `已选图斑（取中心）${selectedFeature.id.slice(0, 8)}…`
            : cursorLngLat
              ? `鼠标位置 (${cursorLngLat[0].toFixed(5)}, ${cursorLngLat[1].toFixed(5)})`
              : lastPointRef.current
                ? `已记住的位置 (${lastPointRef.current[0].toFixed(5)}, ${lastPointRef.current[1].toFixed(5)})`
                : '请点选图斑，或把鼠标移到地图上的问题位置'}
        </div>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="w-full h-8 px-2 text-[12px] leading-normal bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965] cursor-pointer"
        >
          {Object.entries(ISSUE_CATEGORY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <textarea
          rows={2}
          maxLength={500}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="问题说明（例如：核对村道东侧绿色条带，疑似农田误画）"
          className="w-full px-2.5 py-2 text-[11.5px] leading-relaxed bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965] resize-none"
        />
        <div className="flex items-center justify-between">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-[#3F3F46] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={blocking}
              onChange={(e) => setBlocking(e.target.checked)}
              className="accent-rose-600"
            />
            <span>阻断通过</span>
          </label>
          <button
            type="button"
            disabled={!comment.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
            className="h-7 px-3 text-[11px] font-medium text-white bg-[#1B4965] hover:bg-[#153A50] disabled:opacity-50 rounded cursor-pointer"
          >
            {createMutation.isPending ? '提交中…' : '提交问题'}
          </button>
        </div>
      </div>

      {issues.length === 0 ? (
        <div className="py-4 text-center text-[11px] text-[#A1A1AA]">暂无审核问题</div>
      ) : (
        <div className="space-y-3">
          {manualIssues.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-medium text-[#64748B]">
                <span>人工问题</span>
                <span className="font-mono-tabular">{manualIssues.length}</span>
              </div>
              {manualIssues.map(renderIssue)}
            </div>
          )}
          {qualityIssues.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-medium text-[#64748B]">
                <span>系统自检</span>
                <span className="font-mono-tabular">{qualityIssues.length}</span>
              </div>
              {qualityIssues.map(renderIssue)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface ReviewWorkspacePageProps {
  mode?: 'review' | 'deliverable';
}

export function ReviewWorkspacePage({ mode }: ReviewWorkspacePageProps = {}) {
  const { id: taskId = 't-2026-xixi-08' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const pushToast = useToastStore((s) => s.push);
  const theme = useUiStore((s) => s.theme);
  const { t } = useI18n();

  const isDeliverableMode = mode === 'deliverable' || user?.role === 'admin';

  const mapCmdRef = useRef<MapCommandHandle | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // 键盘提示的定时器 + 改类目用的“当前版本”：连续改类时不必等 task 查询刷新即可拿到新 base_version
  const hintTimerRef = useRef<number | null>(null);
  const polygonBaseVersionRef = useRef<number | null>(null);

  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 960 : true,
  );
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1140 : true,
  );
  const [rightTab, setRightTab] = useState<'verdict' | 'stats' | 'changes' | 'issues'>('verdict');
  const [changesFilter, setChangesFilter] = useState<'all' | 'edits'>('edits');
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  // Inspection & layer visibility controls (Esri Satellite imagery as primary reference map)
  const [basemap, setBasemap] = useState<BasemapId>('satellite');
  const [showOrtho, setShowOrtho] = useState(false);
  const [orthoOpacity, setOrthoOpacity] = useState(0.65);
  const [vectorOpacity, setVectorOpacity] = useState(0.42);
  const [blinkHideVectors, setBlinkHideVectors] = useState(false);
  const [visibleClasses, setVisibleClasses] = useState<Set<ClassId>>(
    () => new Set(ALL_CLASS_IDS),
  );
  const [highlightLowConfidence, setHighlightLowConfidence] = useState(true);
  const [onlyManual, setOnlyManual] = useState(false);

  // Selection, hover, viewport
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredFeature, setHoveredFeature] = useState<PolygonFeature | null>(null);
  const [cursorLngLat, setCursorLngLat] = useState<[number, number] | null>(null);
  const [mapZoom, setMapZoom] = useState(16);
  const [viewportBBox, setViewportBBox] = useState<BBox | null>(null);
  const [statsScope, setStatsScope] = useState<'task' | 'bbox' | 'ids'>('task');
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});

  // Reviewer QC checklist & inline verdict state (reset when switching taskId)
  const [checkedParcelIds, setCheckedParcelIds] = useState<Set<string>>(() => new Set());
  const [checkedCriteria, setCheckedCriteria] = useState<Set<string>>(() => new Set());
  const [reviewComment, setReviewComment] = useState('');
  const [commentError, setCommentError] = useState<string | null>(null);
  const [confirmApproveOpen, setConfirmApproveOpen] = useState(false);

  // 键盘流：说明面板开关 + 地图上方的非打断提示（不抢焦点、不弹 toast 队列）
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Modal 的 effect 依赖 onClose，用稳定引用避免每次渲染重挂 effect、把焦点重新抢回关闭按钮
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);
  const [shortcutHint, setShortcutHint] = useState<string | null>(null);

  const showShortcutHint = (message: string) => {
    setShortcutHint(message);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      setShortcutHint(null);
      hintTimerRef.current = null;
    }, 2000);
  };

  useEffect(
    () => () => {
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    setSelectedId(null);
    setHoveredFeature(null);
    setCheckedParcelIds(new Set());
    setCheckedCriteria(new Set());
    setReviewComment('');
    setCommentError(null);
    setConfirmApproveOpen(false);
    setRightTab('verdict');
    setShortcutHint(null);
    polygonBaseVersionRef.current = null;
  }, [taskId]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Load queue for prev/next navigation among unreviewed tasks
  const queueQuery = useQuery({
    queryKey: ['reviews', 'queue', user?.id],
    queryFn: () => tasksApi.list({ page: 1, page_size: 100 }),
    enabled: Boolean(user),
  });

  const unreviewedQueue = useMemo(
    () =>
      (queueQuery.data?.items ?? []).filter(
        (t) =>
          t.status === 'reviewing' && (!t.last_review || t.last_review.action === 'submit'),
      ),
    [queueQuery.data],
  );

  const currentQueueIndex = unreviewedQueue.findIndex((t) => t.id === taskId);
  const nextUnreviewedTask =
    unreviewedQueue.find((t) => t.id !== taskId) ?? null;

  const taskQuery = useQuery({
    queryKey: ['task', taskId, user?.id],
    queryFn: () => tasksApi.get(taskId),
    enabled: Boolean(user),
  });

  const task = taskQuery.data ?? null;
  const viewAllowed = task ? canViewTaskPolygons(task) : false;
  const reviewAllowed = task ? canReviewTask(task, user) : false;

  const imagesQuery = useQuery({
    queryKey: ['task-images', taskId, user?.id],
    queryFn: () => imagesApi.list(taskId),
    enabled: Boolean(task && user),
  });

  const polygonsQuery = useQuery({
    queryKey: ['task-polygons', taskId, user?.id],
    queryFn: () => polygonsApi.list(taskId),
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

  const versionItems = useMemo(() => versionsQuery.data?.items ?? [], [versionsQuery.data]);
  const surveyorEditVersions = useMemo(
    () => versionItems.filter((v) => SURVEYOR_EDIT_TYPES.has(v.change_type)),
    [versionItems],
  );
  const visibleVersions = useMemo(
    () => (changesFilter === 'edits' ? surveyorEditVersions : versionItems),
    [changesFilter, surveyorEditVersions, versionItems],
  );

  const provenance = useMemo(() => {
    const lastEdit = surveyorEditVersions[0] ?? null;
    const submitRec = versionItems.find((v) => v.change_type === 'submit') ?? null;
    const approveRec = versionItems.find((v) => v.change_type === 'approve') ?? null;
    const reviewerUsername =
      approveRec?.changed_by?.username ??
      (task?.last_review?.action === 'approve' || task?.last_review?.action === 'reject'
        ? task.last_review.by.username
        : null);
    return {
      surveyorLabel: resolveUserDisplay(task?.owner.username, task?.assignee),
      reviewerLabel: reviewerUsername ? resolveUserDisplay(reviewerUsername) : '待审核分配',
      lastModifiedAt: lastEdit?.changed_at ?? null,
      submittedAt:
        submitRec?.changed_at ??
        (task?.last_review?.action === 'submit' ? task.last_review.at : null),
      approvedAt:
        approveRec?.changed_at ??
        (task?.last_review?.action === 'approve' ? task.last_review.at : null),
      approvalComment:
        approveRec?.change_log ??
        (task?.last_review?.action === 'approve' ? task.last_review.comment : null),
      editCount: surveyorEditVersions.length,
    };
  }, [surveyorEditVersions, versionItems, task]);

  const handleDeliverableExport = async (format: 'geojson' | 'kml' | 'shapefile') => {
    if (!task) return;
    setExportingFormat(format);
    try {
      const { blob, filename } = await exportApi.downloadVector(task.id, {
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
      pushToast('success', '成品成果已导出', filename);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('warning', '导出提示', msg);
    } finally {
      setExportingFormat(null);
    }
  };

  const allFeatures = polygonsQuery.data?.features ?? [];

  const filteredFeatures = useMemo(() => {
    return allFeatures.filter((f) => {
      if (!visibleClasses.has(f.properties.class_id)) return false;
      if (onlyManual && f.properties.source !== 'manual') return false;
      return true;
    });
  }, [allFeatures, visibleClasses, onlyManual]);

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

  const manualEditedFeatures = useMemo(
    () => allFeatures.filter((f) => f.properties.source === 'manual'),
    [allFeatures],
  );

  const selectedFeature = useMemo(
    () => allFeatures.find((f) => f.id === selectedId) ?? null,
    [allFeatures, selectedId],
  );

  // j / k 的移动队列：与左侧「重点抽查清单」一致（低置信度 + 人工修正去重），
  // 清单为空时退化为当前可见图斑，避免没有抽查目标的测区上快捷键完全失灵。
  const shortcutQueue = useMemo(() => {
    const seen = new Set<string>();
    const queue: PolygonFeature[] = [];
    [...lowConfidenceFeatures, ...manualEditedFeatures].forEach((feature) => {
      if (seen.has(feature.id)) return;
      seen.add(feature.id);
      queue.push(feature);
    });
    return queue.length > 0 ? queue : filteredFeatures;
  }, [lowConfidenceFeatures, manualEditedFeatures, filteredFeatures]);

  const totalQcTargetCount = lowConfidenceFeatures.length + manualEditedFeatures.length;
  const checkedQcCount = useMemo(() => {
    const targetIds = new Set([
      ...lowConfidenceFeatures.map((f) => f.id),
      ...manualEditedFeatures.map((f) => f.id),
    ]);
    let n = 0;
    checkedParcelIds.forEach((id) => {
      if (targetIds.has(id)) n += 1;
    });
    return n;
  }, [lowConfidenceFeatures, manualEditedFeatures, checkedParcelIds]);

  const reviewMutation = useMutation({
    mutationFn: (vars: { action: 'approve' | 'reject'; comment: string | null }) =>
      tasksApi.review(taskId, { action: vars.action, comment: vars.comment }),
    onSuccess: (_updated, vars) => {
      setConfirmApproveOpen(false);
      setReviewComment('');
      setCommentError(null);
      queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      queryClient.invalidateQueries({ queryKey: ['task-versions', taskId] });
      queryClient.invalidateQueries({ queryKey: ['reviews'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });

      if (vars.action === 'approve') {
        pushToast('success', '审核已通过并锁定归档', '任务状态已更新为“已完成”');
      } else {
        pushToast('warning', '已驳回至调查员修改', '驳回意见已写入版本审核记录');
      }
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        pushToast('error', `审核提交失败（${err.code}）`, err.message);
      } else {
        pushToast('error', '审核提交失败，请重试');
      }
    },
  });

  // 键盘 1–7 改类目：沿用编辑器同一条 polygonsApi.update 写入路径（审核员改类由后端 getForEdit 放行）。
  const classMutation = useMutation({
    mutationFn: (vars: {
      feature: PolygonFeature;
      classId: ClassId;
      fromLabel: string;
      toLabel: string;
    }) =>
      polygonsApi
        .update(vars.feature.id, {
          base_version: polygonBaseVersionRef.current ?? task?.current_version ?? 1,
          class_id: vars.classId,
          reason: `审核改类：${vars.fromLabel} → ${vars.toLabel}`,
        })
        .then((res) => ({ res, vars })),
    onSuccess: ({ res, vars }) => {
      polygonBaseVersionRef.current = res.version;
      void queryClient.invalidateQueries({ queryKey: ['task-polygons', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['task-versions', taskId] });
      void queryClient.invalidateQueries({ queryKey: ['task-stats', taskId] });
      showShortcutHint(`已改类 · ${vars.fromLabel} → ${vars.toLabel}（v${res.version}）`);
      pushToast(
        'success',
        `已改为${vars.toLabel}（v${res.version}）`,
        `${vars.feature.id} · 类别修正已写入版本记录`,
      );
    },
    onError: (err) => {
      polygonBaseVersionRef.current = null;
      void queryClient.invalidateQueries({ queryKey: ['task', taskId] });
      if (err instanceof ApiError) {
        pushToast('error', `改类失败（${err.code}）`, err.message);
      } else {
        pushToast('error', '改类失败，请重试');
      }
    },
  });

  const handleRejectClick = () => {
    const trimmed = reviewComment.trim();
    if (!trimmed) {
      setCommentError('驳回修改时必须填写具体的整改意见或引用问题地块');
      return;
    }
    setCommentError(null);
    reviewMutation.mutate({ action: 'reject', comment: trimmed });
  };

  const handleApproveConfirm = () => {
    setCommentError(null);
    reviewMutation.mutate({
      action: 'approve',
      comment: reviewComment.trim() || '经核查边界、分类及面积分布符合要求，同意通过归档。',
    });
  };

  const appendToComment = (snippet: string) => {
    setCommentError(null);
    setReviewComment((prev) => {
      const base = prev.trim();
      if (!base) return snippet;
      if (base.includes(snippet)) return prev;
      return `${base}\n${snippet}`;
    });
  };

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

  const toggleParcelChecked = (id: string) => {
    setCheckedParcelIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCriteria = (id: string) => {
    setCheckedCriteria((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const inspectPolygon = (feature: PolygonFeature) => {
    setSelectedId(feature.id);
    setRightOpen(true);
    mapCmdRef.current?.focusPolygon(feature);
  };

  /* ------------------------------------------------------------------ */
  /* 键盘流：j/k 移动 · a 通过 · r 驳回 · f 问题面板 · 1–7 改类 · ? 说明    */
  /* ------------------------------------------------------------------ */

  const stepShortcutSelection = (delta: 1 | -1) => {
    if (shortcutQueue.length === 0) {
      showShortcutHint('当前没有可定位的待审图斑');
      return;
    }
    const currentIndex = shortcutQueue.findIndex((f) => f.id === selectedId);
    const nextIndex =
      currentIndex < 0 ? (delta === 1 ? 0 : shortcutQueue.length - 1) : currentIndex + delta;
    if (nextIndex < 0 || nextIndex >= shortcutQueue.length) {
      showShortcutHint(delta === 1 ? '已经是最后一条 · j 不循环' : '已经是第一条 · k 不循环');
      return;
    }
    const feature = shortcutQueue[nextIndex];
    // 与点击左侧清单项完全一致：选中 + 展开裁决栏 + 地图定位
    inspectPolygon(feature);
    showShortcutHint(
      `${delta === 1 ? '下一条' : '上一条'} · ${LAND_COVER_MAP[feature.properties.class_id].label} ${feature.id}（${nextIndex + 1}/${shortcutQueue.length}）`,
    );
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(`[data-review-parcel="${CSS.escape(feature.id)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  };

  const focusIssuesPanel = () => {
    setRightOpen(true);
    setRightTab('issues');
    showShortcutHint('已聚焦审核问题面板');
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const panel = document.querySelector<HTMLElement>('[data-review-issues-panel]');
        if (!panel) return;
        const firstIssue = panel.querySelector<HTMLElement>('[data-review-issue]');
        const target = firstIssue ?? panel;
        target.scrollIntoView({ block: 'nearest' });
        target.focus({ preventScroll: true });
      });
    });
  };

  const shortcutApprove = () => {
    if (!reviewAllowed || isDeliverableMode) {
      showShortcutHint('当前任务不可审核 · 已忽略 a');
      return;
    }
    if (reviewMutation.isPending) return;
    setRightOpen(true);
    setRightTab('verdict');
    if (!confirmApproveOpen) {
      // 现有「通过并归档」按钮也要先走一步确认，快捷键不绕过它
      setConfirmApproveOpen(true);
      showShortcutHint('已展开通过确认 · 再按 a 确认归档');
      return;
    }
    handleApproveConfirm();
    showShortcutHint('已提交通过 · 归档中');
  };

  const shortcutReject = () => {
    if (!reviewAllowed || isDeliverableMode) {
      showShortcutHint('当前任务不可审核 · 已忽略 r');
      return;
    }
    if (reviewMutation.isPending) return;
    setRightOpen(true);
    setRightTab('verdict');
    if (!reviewComment.trim()) {
      setCommentError('驳回修改时必须填写具体的整改意见或引用问题地块');
      showShortcutHint('驳回需先填写审核意见 · 已定位到意见框');
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const textarea = document.getElementById('inline-review-comment');
          if (textarea instanceof HTMLTextAreaElement) {
            textarea.focus();
            textarea.scrollIntoView({ block: 'center' });
          }
        });
      });
      return;
    }
    handleRejectClick();
    showShortcutHint('已驳回 · 已提交调查员修改');
  };

  const applyClassShortcut = (classId: ClassId) => {
    if (!selectedFeature) {
      showShortcutHint('未选中图斑 · 1–7 已忽略');
      return;
    }
    if (isDeliverableMode || task?.status !== 'reviewing' || classMutation.isPending) {
      showShortcutHint('当前任务不可编辑图斑 · 已忽略');
      return;
    }
    const before = LAND_COVER_MAP[selectedFeature.properties.class_id];
    const after = LAND_COVER_MAP[classId];
    if (before.class_id === classId) {
      showShortcutHint(`已是${after.label} · 未改动`);
      return;
    }
    classMutation.mutate({
      feature: selectedFeature,
      classId,
      fromLabel: before.label,
      toLabel: after.label,
    });
  };

  useKeyboardShortcuts(
    [
      { key: 'j', handler: () => stepShortcutSelection(1) },
      { key: 'k', handler: () => stepShortcutSelection(-1) },
      { key: 'a', handler: shortcutApprove },
      { key: 'r', handler: shortcutReject },
      { key: 'f', handler: focusIssuesPanel },
      ...ALL_CLASS_IDS.map((classId) => ({
        key: String(classId),
        handler: () => applyClassShortcut(classId),
      })),
      { key: '?', handler: () => setShortcutsOpen(true) },
    ],
    { enabled: !shortcutsOpen },
  );

  // 说明面板打开时再用 ? 关闭（Esc 由 Modal 自己处理）
  useEffect(() => {
    if (!shortcutsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.isComposing) {
        event.preventDefault();
        closeShortcuts();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutsOpen, closeShortcuts]);

  if (taskQuery.isLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#F4F6F8] text-sm text-[#475569]">
        正在加载审核测区影像与质检数据...
      </div>
    );
  }

  if (taskQuery.isError || !task) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[#F4F6F8] p-6">
        <div className="bg-white border border-[#E4E7EC] rounded-md p-6 max-w-md w-full">
          <div className="text-base font-semibold text-[#111827]">无法打开审核工作台</div>
          <p className="text-xs text-[#64748B] mt-2 leading-relaxed">
            {(taskQuery.error as Error)?.message ?? '任务不存在或无权查阅'}
          </p>
          <Link
            to="/reviews"
            className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1B4965] rounded"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回审核工作台</span>
          </Link>
        </div>
      </div>
    );
  }

  const statusMeta = TASK_STATUS_META[task.status];
  const mapBBox = task.bbox ?? DEFAULT_FALLBACK_BBOX;

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#F7F8FA]">
      {/* Dedicated Reviewer Top Rail (48px — Zero Editing Clutter) */}
      <header className="h-12 bg-white border-b border-[#E4E7EC] px-3 lg:px-4 flex items-center justify-between gap-3 shrink-0 z-30">
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            to={isDeliverableMode ? '/archive' : '/reviews'}
            className="inline-flex items-center shrink-0"
            title="LAI-LCS"
          >
            <BrandLogo size="sm" showText={false} tone={theme === 'dark' ? 'dark' : 'light'} />
          </Link>

          <Link
            to={isDeliverableMode ? '/archive' : '/reviews'}
            className="inline-flex items-center gap-1 px-2 h-7 text-xs font-medium text-[#52525B] hover:text-[#18181B] hover:bg-[#F4F5F7] rounded transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {isDeliverableMode ? '成品归档' : t('back_to_reviews')}
            </span>
          </Link>

          <span className="h-4 w-px bg-[#E4E7EC] shrink-0" aria-hidden="true" />

          <h1 className="text-[13.5px] font-semibold text-[#18181B] truncate max-w-[200px] md:max-w-[320px] lg:max-w-[440px]">
            {task.name}
          </h1>

          <span className="font-mono-tabular text-xs font-semibold text-[#18181B] whitespace-nowrap shrink-0">
            v{task.current_version}
          </span>

          <span className="text-[#D4D4D8] shrink-0" aria-hidden="true">
            ·
          </span>

          <span className="text-xs font-medium text-[#52525B] whitespace-nowrap shrink-0">
            {isDeliverableMode
              ? task.status === 'done'
                ? '终审归档成品'
                : statusMeta.label
              : task.status === 'done'
                ? t('bucket_done')
                : task.last_review?.action === 'reject'
                  ? t('bucket_rejected')
                  : t('bucket_unreviewed')}
          </span>

          <span className="hidden xl:inline text-[11px] text-[#71717A] whitespace-nowrap shrink-0">
            {task.assignee ?? task.owner.username}
          </span>
        </div>

        {/* Right: Theme/Lang + Unreviewed Queue Stepper (Reviewer only) + Blink Compare + Overflow */}
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setShortcutsOpen(true)}
            icon={<Keyboard className="h-3.5 w-3.5" aria-hidden="true" />}
            title="键盘快捷键（?）"
            aria-haspopup="dialog"
            aria-keyshortcuts="?"
          >
            快捷键
          </Button>
          <ThemeLangControls compact />

          {!isDeliverableMode && unreviewedQueue.length > 0 && (
            <div className="hidden md:flex items-center h-7 border border-[#D0D5DD] rounded bg-white overflow-hidden text-xs">
              <span className="px-2.5 text-[11.5px] text-[#52525B] font-mono-tabular whitespace-nowrap">
                {currentQueueIndex >= 0
                  ? `${currentQueueIndex + 1}/${unreviewedQueue.length}`
                  : `${unreviewedQueue.length}`}
              </span>
              {nextUnreviewedTask && (
                <>
                  <span className="w-px h-3.5 bg-[#E4E7EC]" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => navigate(`/reviews/${nextUnreviewedTask.id}`)}
                    className="h-full px-2.5 text-[#1B4965] hover:bg-[#F7F8FA] font-medium whitespace-nowrap cursor-pointer"
                  >
                    Next →
                  </button>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onPointerDown={() => setBlinkHideVectors(true)}
            onPointerUp={() => setBlinkHideVectors(false)}
            onPointerLeave={() => setBlinkHideVectors(false)}
            className={`h-7 px-2.5 text-xs font-medium border rounded inline-flex items-center gap-1.5 transition-colors whitespace-nowrap select-none cursor-pointer ${
              blinkHideVectors
                ? 'bg-[#1B4965] text-white border-[#1B4965]'
                : 'bg-white text-[#3F3F46] border-[#D0D5DD] hover:bg-[#F7F8FA]'
            }`}
            title={t('hold_compare')}
          >
            {blinkHideVectors ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{t('hold_compare')}</span>
          </button>

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="h-7 w-7 inline-flex items-center justify-center text-[#52525B] hover:text-[#18181B] hover:bg-[#F4F5F7] border border-[#E4E7EC] rounded cursor-pointer"
              title="更多"
              aria-label="更多"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-1.5 w-48 bg-white border border-[#E4E7EC] rounded shadow-lg py-1 z-[1100] text-xs">
                {user && (
                  <div className="px-3 py-2 border-b border-[#F1F3F5] text-[#71717A]">
                    审核员：<span className="text-[#18181B] font-medium">{user.display_name ?? user.username}</span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    logout();
                    queryClient.clear();
                    navigate('/login', { replace: true });
                  }}
                  className="w-full text-left px-3 py-2 text-[#3F3F46] hover:bg-[#F7F8FA] flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出并返回登录页</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main 3-Column Audit Workbench */}
      <div className="flex-1 flex min-h-0 relative">
        {/* LEFT PANEL: QC Inspection Focus Queue + Layer Controls */}
        <aside
          className={`${
            leftOpen ? 'w-[272px]' : 'w-0'
          } transition-[width] duration-150 bg-white border-r border-[#E4E7EC] flex flex-col overflow-hidden shrink-0 z-20`}
        >
          <div className="w-[272px] h-full flex flex-col">
            <div className="px-3.5 py-2.5 border-b border-[#EDF1F5] flex items-center justify-between shrink-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#111827]">
                <Layers className="w-3.5 h-3.5 text-[#1B4965]" />
                <span>{t('qc_panel')}</span>
              </div>
              <button
                type="button"
                onClick={() => setLeftOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#111827] cursor-pointer"
                title="折叠左侧栏"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto gis-scroll divide-y divide-[#EDF1F5] text-xs">
              {/* Section 1: Priority QC Parcel Queue (Low-confidence + Manual edits) */}
              <section className="p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#18181B]">
                    重点抽查清单
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[#1B4965]">
                    已核 {checkedQcCount}/{totalQcTargetCount}
                  </span>
                </div>

                {/* Low confidence list */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <label className="inline-flex items-center gap-1.5 text-rose-700 font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={highlightLowConfidence}
                        onChange={(e) => setHighlightLowConfidence(e.target.checked)}
                        className="accent-rose-600"
                      />
                      <span>低置信度 (&lt;50%)</span>
                    </label>
                    <span className="font-mono-tabular text-rose-700">
                      {lowConfidenceFeatures.length} 处
                    </span>
                  </div>

                  {lowConfidenceFeatures.length === 0 ? (
                    <div className="text-[11px] text-[#71717A] py-1">无低置信度待复核地块</div>
                  ) : (
                    lowConfidenceFeatures.map((lf) => {
                      const cls = LAND_COVER_MAP[lf.properties.class_id];
                      const done = checkedParcelIds.has(lf.id);
                      return (
                        <div
                          key={lf.id}
                          data-review-parcel={lf.id}
                          className={`px-2 py-1.5 rounded border flex items-center gap-2 transition-colors ${
                            selectedId === lf.id
                              ? 'border-rose-400 bg-rose-50'
                              : 'border-[#EDF1F5] bg-[#FAFAFB] hover:border-rose-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={done}
                            onChange={() => toggleParcelChecked(lf.id)}
                            className="accent-[#1B4965] shrink-0 cursor-pointer"
                            title="标记已核查"
                          />
                          <button
                            type="button"
                            onClick={() => inspectPolygon(lf)}
                            className="flex-1 min-w-0 text-left flex items-center justify-between gap-1.5 cursor-pointer"
                          >
                            <span
                              className={`flex items-center gap-1.5 truncate ${
                                done ? 'line-through text-[#94A3B8]' : 'text-[#18181B]'
                              }`}
                            >
                              <Crosshair className="w-3 h-3 text-rose-600 shrink-0" />
                              <span>{cls.label}</span>
                              <span className="font-mono-tabular text-[10.5px] text-[#71717A] truncate">
                                {lf.id}
                              </span>
                            </span>
                            <span className="font-mono-tabular text-[11px] text-rose-700 font-medium shrink-0">
                              {((lf.properties.confidence ?? 0) * 100).toFixed(0)}%
                            </span>
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Surveyor manual edits list */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label className="inline-flex items-center gap-1.5 text-[#18181B] font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={onlyManual}
                        onChange={(e) => setOnlyManual(e.target.checked)}
                        className="accent-[#1B4965]"
                      />
                      <span>调查员人工修正</span>
                    </label>
                    <span className="font-mono-tabular text-[#52525B]">
                      {manualEditedFeatures.length} 处
                    </span>
                  </div>

                  {manualEditedFeatures.length === 0 ? (
                    <div className="text-[11px] text-[#71717A] py-1">本版本暂无人工修改记录</div>
                  ) : (
                    manualEditedFeatures.map((mf) => {
                      const cls = LAND_COVER_MAP[mf.properties.class_id];
                      const done = checkedParcelIds.has(mf.id);
                      return (
                        <div
                          key={mf.id}
                          data-review-parcel={mf.id}
                          className={`px-2 py-1.5 rounded border flex items-start gap-2 transition-colors ${
                            selectedId === mf.id
                              ? 'border-[#1B4965] bg-[#1B4965]/6'
                              : 'border-[#EDF1F5] bg-[#FAFAFB] hover:border-[#CBD5E1]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={done}
                            onChange={() => toggleParcelChecked(mf.id)}
                            className="accent-[#1B4965] mt-0.5 shrink-0 cursor-pointer"
                            title="标记已核查"
                          />
                          <button
                            type="button"
                            onClick={() => inspectPolygon(mf)}
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span
                                className={`font-medium truncate ${
                                  done ? 'line-through text-[#94A3B8]' : 'text-[#18181B]'
                                }`}
                              >
                                {cls.label} · {mf.id}
                              </span>
                              <span className="font-mono-tabular text-[10.5px] text-[#71717A] shrink-0">
                                v{mf.properties.updated_in_version}
                              </span>
                            </div>
                            {mf.properties.reason && (
                              <div className="text-[10.5px] text-[#52525B] truncate mt-0.5">
                                {mf.properties.reason}
                              </div>
                            )}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* Section 2: Basemap & Opacity */}
              <section className="p-3.5 space-y-3">
                <div>
                  <label
                    htmlFor="review-basemap-select"
                    className="block text-[11px] font-medium text-[#64748B] mb-1"
                  >
                    参考底图
                  </label>
                  <select
                    id="review-basemap-select"
                    value={basemap}
                    onChange={(e) => setBasemap(e.target.value as BasemapId)}
                    className="w-full h-8 px-2.5 text-xs leading-normal bg-[#F8FAFC] border border-[#CBD5E1] rounded focus:outline-none focus:border-[#1B4965] cursor-pointer"
                  >
                    {BASEMAP_OPTIONS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-1.5 font-medium text-[#111827] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showOrtho}
                        onChange={(e) => setShowOrtho(e.target.checked)}
                        className="accent-[#1B4965]"
                      />
                      <span>航拍正射影像</span>
                    </label>
                    <span className="font-mono-tabular text-[11px] text-[#64748B]">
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
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[#334155]">分类矢量填充透明度</span>
                    <span className="font-mono-tabular text-[11px] text-[#64748B]">
                      {Math.round(vectorOpacity * 100)}%
                    </span>
                  </div>
                  <PrecisionSlider
                    min={0.1}
                    max={0.85}
                    step={0.05}
                    value={vectorOpacity}
                    onChange={setVectorOpacity}
                    label="分类矢量填充透明度"
                  />
                </div>
              </section>

              {/* Section 3: 7 Land Cover Layers */}
              <section className="p-3.5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-medium text-[#64748B]">7 类地表覆盖图层</span>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setVisibleClasses(new Set(ALL_CLASS_IDS))}
                      className="text-[#1B4965] hover:underline cursor-pointer"
                    >
                      全显
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleClasses(new Set())}
                      className="text-[#64748B] hover:text-[#111827] cursor-pointer"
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
                          visible ? 'hover:bg-[#F8FAFC]' : 'opacity-50 hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleClassVisibility(cls.class_id)}
                          className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                        >
                          {visible ? (
                            <Eye className="w-3.5 h-3.5 text-[#475569] shrink-0" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                          )}
                          <span
                            className="w-3 h-3 rounded-[2px] shrink-0 border"
                            style={{ backgroundColor: cls.color, borderColor: cls.borderColor }}
                          />
                          <span className="text-[#111827] truncate">{cls.label}</span>
                        </button>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono-tabular text-[11px] text-[#475569] w-5 text-right">
                            {count}
                          </span>
                          <button
                            type="button"
                            onClick={() => soloClass(cls.class_id)}
                            className="text-[10.5px] text-[#64748B] hover:text-[#1B4965] px-1 cursor-pointer"
                          >
                            仅看
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        </aside>

        {/* CENTER READ-ONLY INSPECTION MAP VIEWPORT */}
        <div className="flex-1 relative min-w-0 h-full">
          {shortcutHint && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-none absolute left-1/2 top-3 z-[700] max-w-[calc(100%_-_1.5rem)] -translate-x-1/2 truncate rounded-[var(--gis-radius-pill)] border border-[var(--gis-border)] bg-[var(--gis-surface)] px-3 py-1 text-[11.5px] font-medium text-[var(--gis-ink)] shadow-[var(--gis-shadow-md)]"
            >
              {shortcutHint}
            </div>
          )}
          {!leftOpen && (
            <button
              type="button"
              onClick={() => setLeftOpen(true)}
              className="absolute top-3 left-3 z-[600] bg-white border border-[#E4E7EC] shadow-sm rounded p-2 text-[#334155] hover:text-[#111827] cursor-pointer"
              title="展开质检栏"
            >
              <Layers className="w-4 h-4" />
            </button>
          )}
          {!rightOpen && (
            <button
              type="button"
              onClick={() => setRightOpen(true)}
              className="absolute top-3 right-3 z-[600] bg-white border border-[#E4E7EC] shadow-sm rounded p-2 text-[#334155] hover:text-[#111827] cursor-pointer"
              title="展开审核裁决栏"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}

          {/* Minimal Zoom & Extent Strip (Zero Drawing Tools) */}
          <div
            className={`absolute ${
              leftOpen ? 'top-3 left-3' : 'top-14 left-3'
            } z-[600] bg-white border border-[#E4E7EC] rounded-md shadow-sm p-1 flex flex-col gap-0.5`}
          >
            <button
              type="button"
              onClick={() => mapCmdRef.current?.zoomIn()}
              className="w-9 h-8 rounded flex items-center justify-center text-[#334155] hover:bg-[#F1F5F9] cursor-pointer"
              title="放大"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => mapCmdRef.current?.zoomOut()}
              className="w-9 h-8 rounded flex items-center justify-center text-[#334155] hover:bg-[#F1F5F9] cursor-pointer"
              title="缩小"
            >
              <Minus className="w-4 h-4" />
            </button>
            <div className="h-px bg-[#EDF1F5] my-0.5" />
            <button
              type="button"
              onClick={() => mapCmdRef.current?.fitTaskBounds()}
              className="w-9 h-8 rounded flex items-center justify-center text-[#334155] hover:bg-[#F1F5F9] cursor-pointer"
              title="缩放至测区全幅"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {viewAllowed ? (
            <GisMapCanvas
              bbox={mapBBox}
              images={imagesQuery.data?.items ?? []}
              imagePreviews={imagePreviews}
              features={blinkHideVectors ? [] : filteredFeatures}
              selectedId={selectedId}
              hoveredId={hoveredFeature?.id ?? null}
              toolMode="select"
              canEdit={false}
              basemap={basemap}
              showOrtho={showOrtho}
              orthoOpacity={orthoOpacity}
              vectorOpacity={vectorOpacity}
              highlightLowConfidence={highlightLowConfidence}
              onBasemapFallback={() => {
                setBasemap('offline');
                pushToast('info', '已切换至离线测绘网格底图');
              }}
              onSelectFeature={(id) => {
                setSelectedId(id);
                if (id) setRightOpen(true);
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
              onDrawComplete={() => {}}
              onGeometryCommit={() => {}}
              onEraseFeature={() => {}}
              onInvalidGeometry={() => {}}
              commandRef={mapCmdRef}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-[#E9EEF3] p-6">
              <div className="bg-white border border-[#E4E7EC] rounded-md p-6 max-w-md text-center">
                <div className="text-sm font-semibold text-[#111827]">
                  当前任务状态为“{statusMeta.label}”，暂不可审阅矢量成果
                </div>
              </div>
            </div>
          )}

          {/* Hover Attribute Card */}
          {hoveredFeature && (
            <div className="absolute bottom-11 right-3 z-[650] pointer-events-none w-[284px] bg-white/96 border border-[#CBD5E1] shadow-md rounded-md p-3 text-xs">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EDF1F5]">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-3 h-3 rounded-[2px] shrink-0 border"
                    style={{
                      backgroundColor: LAND_COVER_MAP[hoveredFeature.properties.class_id].color,
                      borderColor: LAND_COVER_MAP[hoveredFeature.properties.class_id].borderColor,
                    }}
                  />
                  <span className="font-semibold text-[#111827] truncate">
                    {LAND_COVER_MAP[hoveredFeature.properties.class_id].label}
                  </span>
                  <span className="font-mono-tabular text-[10.5px] text-[#64748B]">
                    {hoveredFeature.id}
                  </span>
                </div>
                <span className="text-[11px] text-[#475569] shrink-0">
                  {hoveredFeature.properties.source === 'ai' ? 'AI 推理' : '人工修正'}
                </span>
              </div>
              <dl className="mt-2 space-y-1.5 text-[11.5px]">
                <div className="flex justify-between gap-2">
                  <dt className="text-[#64748B] shrink-0">面积{USE_MOCK ? '（演示）' : ''}</dt>
                  <dd className="font-mono-tabular text-[#111827] text-right whitespace-nowrap">
                    {hoveredFeature.properties.area_mu.toFixed(2)} 亩 ·{' '}
                    {hoveredFeature.properties.area_m2.toLocaleString('zh-CN')} m²
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#64748B]">AI 置信度</dt>
                  <dd
                    className={`font-mono-tabular ${
                      hoveredFeature.properties.confidence !== null &&
                      hoveredFeature.properties.confidence < 0.5
                        ? 'text-rose-700 font-semibold'
                        : 'text-[#111827]'
                    }`}
                  >
                    {hoveredFeature.properties.confidence !== null
                      ? `${(hoveredFeature.properties.confidence * 100).toFixed(1)}%`
                      : '人工新增'}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {/* Coordinate HUD */}
          <div className="absolute bottom-3 left-3 z-[600] bg-white/92 border border-[#E4E7EC] rounded px-2.5 py-1 text-[11px] font-mono-tabular text-[#334155] flex items-center gap-2.5 pointer-events-none shadow-xs max-w-[calc(100%-24px)]">
            <span>
              {cursorLngLat
                ? `LNG ${cursorLngLat[0].toFixed(5)}°  LAT ${cursorLngLat[1].toFixed(5)}°`
                : `CENTER ${((mapBBox[0] + mapBBox[2]) / 2).toFixed(5)}°E, ${((mapBBox[1] + mapBBox[3]) / 2).toFixed(5)}°N`}
            </span>
            <span className="text-[#CBD5E1]">|</span>
            <span>EPSG:4326</span>
            <span className="text-[#CBD5E1]">|</span>
            <span>Z{mapZoom}</span>
            <span className="text-[#CBD5E1] hidden sm:inline">|</span>
            <span className="hidden sm:inline">
              {blinkHideVectors ? '底图对照中' : `显示 ${filteredFeatures.length}/${allFeatures.length} 块`}
            </span>
          </div>
        </div>

        {/* RIGHT PANEL: Audit Verdict Console / Area Stats / Change Log */}
        <aside
          className={`${
            rightOpen ? 'w-[344px]' : 'w-0'
          } transition-[width] duration-150 bg-white border-l border-[#E4E7EC] flex flex-col overflow-hidden shrink-0 z-20`}
        >
          <div className="w-[344px] h-full flex flex-col">
            <div className="px-2 pt-2 border-b border-[#E4E7EC] flex items-center justify-between shrink-0 bg-[#F8FAFC]">
              <div className="flex items-center gap-0.5">
                {(
                  [
                    {
                      id: 'verdict' as const,
                      label: isDeliverableMode ? '成品档案' : t('tab_verdict'),
                      Icon: isDeliverableMode ? FileCheck2 : ClipboardCheck,
                    },
                    { id: 'stats' as const, label: t('tab_stats'), Icon: BarChart3 },
                    {
                      id: 'changes' as const,
                      label:
                        surveyorEditVersions.length > 0
                          ? `修改记录 (${surveyorEditVersions.length})`
                          : t('tab_changes'),
                      Icon: History,
                    },
                    {
                      id: 'issues' as const,
                      label: '审核问题',
                      Icon: MessageSquareWarning,
                    },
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
                          ? 'border-[#1B4965] text-[#1B4965] bg-white rounded-t'
                          : 'border-transparent text-[#475569] hover:text-[#111827]'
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
                className="p-1.5 mb-1 text-[#64748B] hover:text-[#111827] cursor-pointer"
                title="折叠右侧栏"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* TAB 1: Admin Deliverable Custody OR Reviewer Audit Verdict */}
            {rightTab === 'verdict' && isDeliverableMode && (
              <div className="flex-1 overflow-y-auto gis-scroll p-4 space-y-4 text-xs">
                <div className="p-3 rounded border border-emerald-200 bg-emerald-50/60 space-y-1">
                  <div className="inline-flex items-center gap-1.5 font-semibold text-emerald-900">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    <span>
                      {task.status === 'done'
                        ? `终审归档成品 · v${task.current_version}`
                        : `过程态只读监控 · ${statusMeta.label}`}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-emerald-800/90 leading-relaxed">
                    管理员仅接收并检视最终成果与责任链档案，不介入调查编辑与审核流转操作。
                  </p>
                </div>

                {/* Full Chain-of-Custody Metadata */}
                <dl className="border border-[#E4E7EC] rounded divide-y divide-[#F1F3F5] bg-white">
                  {[
                    ['调查员', provenance.surveyorLabel],
                    ['审核员', provenance.reviewerLabel],
                    ['最后修改时间', formatTimeFull(provenance.lastModifiedAt)],
                    ['提交审核时间', formatTimeFull(provenance.submittedAt)],
                    ['终审通过时间', formatTimeFull(provenance.approvedAt)],
                    ['人工修正次数', `${provenance.editCount} 次（共 ${allFeatures.length} 个图斑）`],
                  ].map(([k, val]) => (
                    <div key={k} className="px-3 py-2 flex items-center justify-between gap-2">
                      <dt className="text-[#71717A] shrink-0">{k}</dt>
                      <dd className="font-mono-tabular text-[#18181B] text-right truncate">
                        {val}
                      </dd>
                    </div>
                  ))}
                </dl>

                {provenance.approvalComment && (
                  <div className="p-3 rounded border border-[#E4E7EC] bg-[#FAFAFB] space-y-1">
                    <div className="text-[11px] font-medium text-[#71717A]">终审意见</div>
                    <p className="text-[#3F3F46] leading-relaxed">{provenance.approvalComment}</p>
                  </div>
                )}

                {/* Deliverable Direct Export Controls */}
                <div className="pt-2 border-t border-[#E4E7EC] space-y-2">
                  <div className="text-[11.5px] font-semibold text-[#18181B]">成品成果导出</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={exportingFormat !== null}
                      onClick={() => handleDeliverableExport('geojson')}
                      className="h-8 px-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>GeoJSON</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportingFormat !== null}
                      onClick={() => handleDeliverableExport('kml')}
                      className="h-8 px-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#D0D5DD] hover:bg-[#F7F8FA] rounded disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>KML</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate(`/tasks/${task.id}/stats`)}
                    className="w-full h-8 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#1B4965] bg-white border border-[#1B4965]/35 hover:bg-[#1B4965]/5 rounded cursor-pointer"
                  >
                    <BarChart3 className="w-3.5 h-3.5" />
                    <span>打开完整面积统计与报表</span>
                  </button>
                  <Link to={'/tasks/' + task.id + '/report'} className="block rounded border border-[#D0D5DD] px-3 py-2 text-center text-xs font-medium text-[#1B4965] hover:bg-[#F7F8FA]">查看与下载调查报告</Link>
                </div>
              </div>
            )}

            {rightTab === 'verdict' && !isDeliverableMode && (
              <div className="flex-1 overflow-y-auto gis-scroll p-4 space-y-4 text-xs">
                <Link to={'/tasks/' + task.id + '/quality'} className="block rounded border border-[#D0D5DD] px-3 py-2 text-center text-xs font-medium text-[#1B4965] hover:bg-[#F7F8FA]">核对调查范围与图斑质量</Link>
                {/* Compact Hairline Audit Summary Strip */}
                <div className="grid grid-cols-4 border border-[#E4E7EC] rounded divide-x divide-[#E4E7EC] bg-[#FAFAFB] text-center">
                  <div className="py-2">
                    <div className="text-[10.5px] text-[#71717A]">总地块</div>
                    <div className="font-mono-tabular text-sm font-semibold text-[#18181B] mt-0.5">
                      {allFeatures.length}
                    </div>
                  </div>
                  <div className="py-2">
                    <div className="text-[10.5px] text-[#71717A]">人工修正</div>
                    <div className="font-mono-tabular text-sm font-semibold text-[#1B4965] mt-0.5">
                      {manualEditedFeatures.length}
                    </div>
                  </div>
                  <div className="py-2">
                    <div className="text-[10.5px] text-[#71717A]">低置信度</div>
                    <div
                      className={`font-mono-tabular text-sm font-semibold mt-0.5 ${
                        lowConfidenceFeatures.length > 0 ? 'text-rose-700' : 'text-[#18181B]'
                      }`}
                    >
                      {lowConfidenceFeatures.length}
                    </div>
                  </div>
                  <div className="py-2">
                    <div className="text-[10.5px] text-[#71717A]">已核查</div>
                    <div className="font-mono-tabular text-sm font-semibold text-[#18181B] mt-0.5">
                      {checkedQcCount}/{totalQcTargetCount}
                    </div>
                  </div>
                </div>

                {/* Surveyor Modification Summary Card (direct visibility for Reviewer) */}
                <div className="p-3 rounded border border-[#E4E7EC] bg-[#FAFAFB] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold text-[#18181B]">
                      调查员修改概况
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setChangesFilter('edits');
                        setRightTab('changes');
                      }}
                      className="text-[11px] font-medium text-[#1B4965] hover:underline cursor-pointer"
                    >
                      查看全部修改记录 ({surveyorEditVersions.length}) →
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-y-1 gap-x-2 text-[11px] text-[#52525B]">
                    <div>
                      调查员：<span className="text-[#18181B]">{provenance.surveyorLabel}</span>
                    </div>
                    <div className="font-mono-tabular text-right">
                      修改 {surveyorEditVersions.length} 次
                    </div>
                    <div className="col-span-2 font-mono-tabular text-[#71717A]">
                      最后修改：{formatTimeFull(provenance.lastModifiedAt)} · 提交：
                      {formatTimeFull(provenance.submittedAt)}
                    </div>
                  </div>
                </div>

                {/* Submission / Previous Review Note */}
                {task.last_review && (
                  <div
                    className={`p-3 rounded border text-[11.5px] leading-relaxed ${
                      task.last_review.action === 'reject'
                        ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                        : task.last_review.action === 'approve'
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                          : 'bg-[#F8FAFC] border-[#E4E7EC] text-[#334155]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-medium mb-1">
                      <span>
                        {task.last_review.action === 'submit'
                          ? `调查员送审说明（${task.last_review.by.username}）`
                          : task.last_review.action === 'reject'
                            ? `上次驳回意见（${task.last_review.by.username}）`
                            : `终审归档意见（${task.last_review.by.username}）`}
                      </span>
                      <span className="font-mono-tabular text-[10.5px] opacity-75">
                        {formatTimeShort(task.last_review.at)}
                      </span>
                    </div>
                    <p>{task.last_review.comment ?? '无附加说明'}</p>
                  </div>
                )}

                {/* Currently Selected Polygon Inspection Card + Cite to Comment */}
                {selectedFeature && (
                  <div className="p-3 rounded border border-[#1B4965]/30 bg-[#F8FAFC] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3 h-3 rounded-[2px] border shrink-0"
                          style={{
                            backgroundColor:
                              LAND_COVER_MAP[selectedFeature.properties.class_id].color,
                            borderColor:
                              LAND_COVER_MAP[selectedFeature.properties.class_id].borderColor,
                          }}
                        />
                        <span className="font-semibold text-[#18181B] truncate">
                          {LAND_COVER_MAP[selectedFeature.properties.class_id].label}
                        </span>
                        <span className="font-mono-tabular text-[11px] text-[#64748B] truncate">
                          {selectedFeature.id}
                        </span>
                      </div>
                      {reviewAllowed && (
                        <button
                          type="button"
                          onClick={() => {
                            const clsLabel =
                              LAND_COVER_MAP[selectedFeature.properties.class_id].label;
                            const confText =
                              selectedFeature.properties.confidence !== null
                                ? `，置信度 ${(selectedFeature.properties.confidence * 100).toFixed(0)}%`
                                : '';
                            appendToComment(
                              `[${selectedFeature.id} · ${clsLabel}${confText}] 请复核该地块边界与类别。`,
                            );
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#1B4965] bg-white border border-[#1B4965]/30 rounded hover:bg-[#1B4965]/6 shrink-0 cursor-pointer"
                        >
                          <Quote className="w-3 h-3" />
                          <span>引用至意见</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] font-mono-tabular text-[#334155]">
                      <div>
                        面积：{selectedFeature.properties.area_mu.toFixed(2)} 亩
                      </div>
                      <div>
                        置信度：
                        {selectedFeature.properties.confidence !== null
                          ? `${(selectedFeature.properties.confidence * 100).toFixed(1)}%`
                          : '人工新增'}
                      </div>
                      <div className="col-span-2 font-sans text-[#52525B]">
                        来源：
                        {selectedFeature.properties.source === 'manual'
                          ? `人工修正（v${selectedFeature.properties.updated_in_version} · ${selectedFeature.properties.modified_by?.username ?? ''}）`
                          : 'AI 自动分割'}
                        {selectedFeature.properties.reason
                          ? ` — ${selectedFeature.properties.reason}`
                          : ''}
                      </div>
                    </div>
                  </div>
                )}

                {/* Structured QC Checklist */}
                <div className="space-y-2 pt-1">
                  <div className="text-[11px] font-semibold text-[#18181B]">审阅核查要点</div>
                  <div className="space-y-1.5">
                    {QC_CHECKLIST_ITEMS.map((item) => (
                      <label
                        key={item.id}
                        className="flex items-start gap-2 text-[11.5px] text-[#3F3F46] leading-snug cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checkedCriteria.has(item.id)}
                          onChange={() => toggleCriteria(item.id)}
                          className="accent-[#1B4965] mt-0.5 shrink-0"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Inline Audit Decision Form */}
                {reviewAllowed ? (
                  <div className="pt-3 border-t border-[#E4E7EC] space-y-3">
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="inline-review-comment"
                          className="text-[11.5px] font-semibold text-[#18181B]"
                        >
                          审核意见（驳回必填）
                        </label>
                        <span className="font-mono-tabular text-[10.5px] text-[#71717A]">
                          {reviewComment.length}/500
                        </span>
                      </div>
                      <textarea
                        id="inline-review-comment"
                        rows={4}
                        maxLength={500}
                        value={reviewComment}
                        onChange={(e) => {
                          setReviewComment(e.target.value);
                          if (commentError) setCommentError(null);
                        }}
                        placeholder="点击地图地块可“引用至意见”，或直接填写核查结果与整改要求..."
                        className="w-full px-2.5 py-2 text-xs leading-relaxed bg-white border border-[#CBD5E1] rounded focus:outline-none focus:border-[#1B4965] resize-none"
                      />
                      {commentError && (
                        <div className="mt-1 text-[11px] text-rose-700">{commentError}</div>
                      )}
                    </div>

                    {/* Quick Reject Phrase Inserters */}
                    <div className="space-y-1">
                      <div className="text-[10.5px] text-[#71717A]">常用驳回条款（点击填入）：</div>
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_REJECT_TEMPLATES.map((tpl) => (
                          <button
                            key={tpl}
                            type="button"
                            onClick={() => appendToComment(tpl)}
                            className="px-2 py-1 text-[11px] text-[#475569] bg-[#F8FAFC] hover:bg-[#EDF1F5] border border-[#E2E8F0] rounded text-left transition-colors cursor-pointer"
                          >
                            + {tpl}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Approve / Reject Action Bar */}
                    {confirmApproveOpen ? (
                      <div className="p-3 bg-emerald-50 border border-emerald-200 rounded space-y-2.5">
                        <div className="text-[11.5px] text-emerald-950 font-medium">
                          确认通过并归档 v{task.current_version}？
                        </div>
                        <p className="text-[11px] text-emerald-800 leading-relaxed">
                          通过后任务状态将变更为“已完成”，所有多边形自动锁定不可再编辑。
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmApproveOpen(false)}
                            className="flex-1 h-8 text-xs text-[#3F3F46] bg-white border border-[#D0D5DD] rounded hover:bg-[#F7F8FA] cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={reviewMutation.isPending}
                            onClick={handleApproveConfirm}
                            className="flex-1 h-8 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded cursor-pointer"
                          >
                            {reviewMutation.isPending ? '提交中...' : '确认通过归档'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={reviewMutation.isPending}
                          onClick={handleRejectClick}
                          className="h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-rose-700 bg-white hover:bg-rose-50 border border-rose-300 rounded transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>驳回修改</span>
                        </button>
                        <button
                          type="button"
                          disabled={reviewMutation.isPending}
                          onClick={() => setConfirmApproveOpen(true)}
                          className="h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>通过并归档</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded space-y-2">
                    <div className="inline-flex items-center gap-1.5 text-emerald-800 font-medium">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>本任务已终审归档（只读）</span>
                    </div>
                    {nextUnreviewedTask && (
                      <button
                        type="button"
                        onClick={() => navigate(`/reviews/${nextUnreviewedTask.id}`)}
                        className="w-full h-8 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded cursor-pointer"
                      >
                        前往下一项未审核任务
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: Area Statistics */}
            {rightTab === 'issues' && (
              <div
                data-review-issues-panel
                tabIndex={-1}
                aria-label="审核问题面板"
                className="flex-1 overflow-y-auto gis-scroll p-4 text-xs"
              >
                <WorkspaceIssuesPanel
                  taskId={taskId}
                  selectedFeature={selectedFeature}
                  cursorLngLat={cursorLngLat}
                  onLocate={(issue) => {
                    const target = issue.feature_id
                      ? allFeatures.find((f) => f.id === issue.feature_id)
                      : null;
                    if (target) {
                      mapCmdRef.current?.focusPolygon(target);
                    } else {
                      mapCmdRef.current?.focusPoint(issue.point[0], issue.point[1]);
                    }
                  }}
                />
              </div>
            )}

            {rightTab === 'stats' && (
              <div className="flex-1 overflow-y-auto gis-scroll p-3.5 space-y-3.5 text-xs">
                <div className="flex items-center gap-1 p-0.5 bg-[#E9EEF3] rounded">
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
                          ? 'bg-white text-[#111827] shadow-xs'
                          : 'text-[#475569] hover:text-[#111827]'
                      }`}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>

                {USE_MOCK && (
                  <div className="text-[11px] text-[#64748B] leading-relaxed">
                    注：当前为演示面积；接入后端后按{' '}
                    <span className="font-mono-tabular">WGS84</span> 椭球计算面积。
                  </div>
                )}

                {statsScope === 'ids' && !selectedId ? (
                  <div className="py-10 text-center text-[#64748B]">
                    请在地图上单击一个地块后查看单地块面积统计。
                  </div>
                ) : statsQuery.data ? (
                  <>
                    <div className="grid grid-cols-2 border border-[#E4E7EC] rounded divide-x divide-[#E4E7EC] bg-[#F8FAFC]">
                      <div className="p-2.5">
                        <div className="text-[10.5px] text-[#64748B]">总面积（亩）</div>
                        <div className="mt-0.5 font-mono-tabular text-base font-semibold text-[#111827]">
                          {statsQuery.data.total_area_mu.toFixed(2)}
                        </div>
                      </div>
                      <div className="p-2.5">
                        <div className="text-[10.5px] text-[#64748B]">总面积（m²）</div>
                        <div className="mt-0.5 font-mono-tabular text-base font-semibold text-[#111827]">
                          {statsQuery.data.total_area_m2.toLocaleString('zh-CN', {
                            maximumFractionDigits: 1,
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="border border-[#EDF1F5] rounded p-2.5">
                      <div className="flex items-center justify-between text-[11px] text-[#64748B] mb-1">
                        <span>7 类面积分布（亩）</span>
                        <span className="font-mono-tabular">v{statsQuery.data.version}</span>
                      </div>
                      <MiniStatsChart stats={statsQuery.data} />
                    </div>

                    <table className="w-full text-[11.5px] border-collapse">
                      <thead>
                        <tr className="border-b border-[#E4E7EC] text-[#64748B]">
                          <th className="py-1.5 text-left font-medium">类别</th>
                          <th className="py-1.5 text-right font-medium">块数</th>
                          <th className="py-1.5 text-right font-medium">亩</th>
                          <th className="py-1.5 text-right font-medium">占比</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F1F5F9]">
                        {statsQuery.data.items.map((item) => {
                          const cls = LAND_COVER_MAP[item.class_id];
                          return (
                            <tr key={item.class_id}>
                              <td className="py-1.5 flex items-center gap-1.5 text-[#111827]">
                                <span
                                  className="w-2.5 h-2.5 rounded-[2px] border shrink-0"
                                  style={{
                                    backgroundColor: cls.color,
                                    borderColor: cls.borderColor,
                                  }}
                                />
                                <span>{cls.label}</span>
                              </td>
                              <td className="py-1.5 text-right font-mono-tabular text-[#475569]">
                                {item.polygon_count}
                              </td>
                              <td className="py-1.5 text-right font-mono-tabular text-[#111827]">
                                {item.area_mu.toFixed(2)}
                              </td>
                              <td className="py-1.5 text-right font-mono-tabular text-[#475569]">
                                {(item.ratio * 100).toFixed(1)}%
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </>
                ) : (
                  <div className="py-8 text-center text-[#64748B]">正在加载统计数据...</div>
                )}
              </div>
            )}

            {/* TAB 3: Surveyor Modification Records & Full Workflow Traceability */}
            {rightTab === 'changes' && (
              <div className="flex-1 overflow-y-auto gis-scroll p-3.5 text-xs space-y-3">
                <div className="flex items-center gap-1 p-0.5 bg-[#E9EEF3] rounded">
                  <button
                    type="button"
                    onClick={() => setChangesFilter('edits')}
                    className={`flex-1 py-1 text-[11.5px] font-medium rounded transition-colors cursor-pointer ${
                      changesFilter === 'edits'
                        ? 'bg-white text-[#111827] shadow-xs'
                        : 'text-[#475569] hover:text-[#111827]'
                    }`}
                  >
                    仅调查员修改 ({surveyorEditVersions.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setChangesFilter('all')}
                    className={`flex-1 py-1 text-[11.5px] font-medium rounded transition-colors cursor-pointer ${
                      changesFilter === 'all'
                        ? 'bg-white text-[#111827] shadow-xs'
                        : 'text-[#475569] hover:text-[#111827]'
                    }`}
                  >
                    全部流转 ({versionItems.length})
                  </button>
                </div>

                <div className="text-[11px] text-[#64748B]">
                  点击地块编号可在卫星底图上直接定位核查对应修改区域：
                </div>

                {visibleVersions.length === 0 ? (
                  <div className="py-8 text-center text-[#71717A]">
                    该任务暂无调查员人工修改记录
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {visibleVersions.map((v, idx) => {
                      const isEdit = SURVEYOR_EDIT_TYPES.has(v.change_type);
                      return (
                        <div
                          key={`${v.version}-${v.change_type}-${idx}`}
                          className={`p-2.5 border rounded space-y-1.5 ${
                            isEdit
                              ? 'border-[#CBD5E1] bg-white'
                              : 'border-[#EDF1F5] bg-[#F8FAFC]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono-tabular font-semibold text-[#111827]">
                                v{v.version}
                              </span>
                              <span
                                className={`font-medium ${
                                  v.change_type === 'approve'
                                    ? 'text-emerald-700'
                                    : v.change_type === 'reject'
                                      ? 'text-rose-700'
                                      : 'text-[#1B4965]'
                                }`}
                              >
                                {CHANGE_TYPE_LABELS[v.change_type]}
                              </span>
                            </div>
                            <span className="font-mono-tabular text-[10.5px] text-[#64748B]">
                              {formatTimeFull(v.changed_at)}
                            </span>
                          </div>
                          {v.change_log && (
                            <div className="text-[11.5px] text-[#334155] leading-relaxed">
                              {v.change_log}
                            </div>
                          )}
                          {v.affected_ids.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {v.affected_ids.map((pid) => {
                                const match = allFeatures.find((f) => f.id === pid);
                                return (
                                  <button
                                    key={pid}
                                    type="button"
                                    disabled={!match}
                                    onClick={() => match && inspectPolygon(match)}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 font-mono-tabular text-[10.5px] bg-[#F8FAFC] border border-[#CBD5E1] rounded text-[#1B4965] hover:border-[#1B4965] disabled:opacity-45 cursor-pointer"
                                  >
                                    <Crosshair className="w-2.5 h-2.5" />
                                    <span>{pid}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                          <div className="text-[10.5px] font-mono-tabular text-[#64748B]">
                            {v.changed_by
                              ? resolveUserDisplay(v.changed_by.username)
                              : 'AI 分割模型'}{' '}
                            · {v.polygon_count} 块
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 键盘快捷键说明：? 打开，Esc / ? / 关闭按钮收起 */}
      <Modal
        open={shortcutsOpen}
        onClose={closeShortcuts}
        title="键盘快捷键"
        description="焦点在输入框 / 下拉框 / 可编辑区域，或已有弹窗打开时不触发；⌘/Ctrl 组合键仍交给浏览器。"
        size="md"
        topInset={48}
        footer={
          <>
            <span className="mr-auto text-[11px] text-[var(--gis-ink-muted)]">按 Esc 关闭</span>
            <Button variant="primary" size="sm" onClick={closeShortcuts}>
              知道了
            </Button>
          </>
        }
      >
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr className="border-b border-[var(--gis-border)] text-left text-[11px] text-[var(--gis-ink-muted)]">
              <th scope="col" className="w-[92px] pb-2 pr-3 font-medium">
                按键
              </th>
              <th scope="col" className="pb-2 font-medium">
                作用
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--gis-border)]">
            {SHORTCUT_ROWS.map((row) => (
              <tr key={row.keys.join('+')}>
                <td className="py-2 pr-3 align-top">
                  <span className="flex flex-wrap gap-1">
                    {row.keys.map((key) => (
                      <kbd
                        key={key}
                        className="inline-flex min-w-[24px] items-center justify-center rounded-[var(--gis-radius-sm)] border border-[var(--gis-border)] bg-[var(--gis-surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--gis-ink)]"
                      >
                        {key}
                      </kbd>
                    ))}
                  </span>
                </td>
                <td className="py-2 leading-relaxed text-[var(--gis-ink-secondary)]">
                  {row.description}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Modal>
    </div>
  );
}
