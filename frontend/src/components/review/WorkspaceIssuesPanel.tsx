import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MapPin, Undo2, XCircle } from 'lucide-react';
import { issuesApi } from '../../api/endpoints';
import { invalidateTaskIssues } from '../../hooks/useTaskWorkspace';
import {
  ISSUE_CATEGORY_LABELS,
  ISSUE_SEVERITY_META,
  ISSUE_STATUS_META,
  issueConfidenceText,
} from '../../constants/reviewIssues';
import { useToastStore } from '../../stores/toastStore';
import type { PolygonFeature, ReviewIssue } from '../../types/api';

interface WorkspaceIssuesPanelProps {
  taskId: string;
  selectedFeature?: PolygonFeature | null;
  cursorLngLat?: [number, number] | null;
  onLocate: (issue: ReviewIssue) => void;
}

/** 图斑质心，作为"提交问题时"的默认定位点。 */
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

/**
 * 审核工作台的「审核问题」面板：
 * - 人工问题保留提交 / 确认解决 / 退回 / 取消流程；
 * - 基期自检条目只作为建议：显示来源、severity、rule_code，提供「忽略此条」，不出现整改/退回按钮。
 */
export function WorkspaceIssuesPanel({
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
  const unresolved = issues.filter((issue) => issue.status === 'open' || issue.status === 'fixed')
    .length;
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
      invalidateTaskIssues(queryClient, taskId);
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
      invalidateTaskIssues(queryClient, taskId);
      pushToast('success', vars.action === 'confirm' ? '问题已解决' : '已退回整改');
    },
    onError: (err) => {
      pushToast('error', '操作失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (issueId: string) => issuesApi.cancel(issueId),
    onSuccess: () => {
      invalidateTaskIssues(queryClient, taskId);
      pushToast('success', '问题已取消');
    },
    onError: (err) => {
      pushToast('error', '操作失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const ignoreMutation = useMutation({
    mutationFn: (issueId: string) => issuesApi.cancel(issueId),
    onSuccess: () => {
      invalidateTaskIssues(queryClient, taskId);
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
        className="rounded border border-line bg-surface p-2.5 space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] border ${
                isSelfCheck
                  ? 'bg-inset text-ink-2 border-line'
                  : 'bg-accent-soft text-accent-ink border-accent/30'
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
                  <span className="font-mono-tabular text-[10px] text-ink-3">{issue.rule_code}</span>
                )}
              </>
            ) : (
              <>
                <span className="text-[11px] font-medium text-ink">
                  {ISSUE_CATEGORY_LABELS[issue.category] ?? issue.category}
                </span>
                {issue.blocking && <span className="text-[10px] text-danger">阻断</span>}
              </>
            )}
          </div>
          <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] border ${statusMeta.cls}`}>
            {statusMeta.label}
          </span>
        </div>

        <div className="text-[11px] text-ink-2 leading-snug break-words">{issue.comment}</div>

        {issue.fix_note && (
          <div className="text-[10.5px] text-ink-3 leading-snug">
            整改：{issue.fix_note}（v{issue.fixed_version}）
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tabular text-ink-3">
          <span>{anchorDesc(issue)}</span>
          <span className="truncate">
            {isSelfCheck
              ? `${issueConfidenceText(issue.confidence)} · 基期自检`
              : issue.raised_by.username}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => onLocate(issue)}
            className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-accent-ink bg-surface border border-accent/30 rounded hover:bg-accent/6 cursor-pointer"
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
                className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-ink-2 bg-surface border border-line-strong rounded hover:bg-raised disabled:opacity-50 cursor-pointer"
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
                    className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-success bg-success-soft hover:bg-success/20 rounded cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>确认解决</span>
                  </button>
                  <button
                    type="button"
                    disabled={resolveMutation.isPending}
                    onClick={() => resolveMutation.mutate({ id: issue.id, action: 'return' })}
                    className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-warning bg-warning-soft border border-warning/30 rounded hover:bg-warning-soft cursor-pointer"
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
                  className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-ink-2 bg-surface border border-line-strong rounded hover:bg-raised cursor-pointer"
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
        <div className="text-[11px] font-semibold text-ink">
          审核问题
          {unresolved > 0 && (
            <span className="ml-1.5 text-danger font-mono-tabular">{unresolved} 未解决</span>
          )}
        </div>
        <div className="text-[10px] font-mono-tabular text-ink-3">
          人工 {manualIssues.length} · 自检 {qualityIssues.length}
        </div>
      </div>

      <div className="p-2.5 rounded border border-line bg-subtle space-y-2">
        <div className="text-[10.5px] text-ink-3">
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
          className="w-full h-8 px-2 text-[12px] leading-normal bg-surface border border-line-strong rounded focus:outline-none focus:border-accent cursor-pointer"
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
          className="w-full px-2.5 py-2 text-[11.5px] leading-relaxed bg-surface border border-line-strong rounded focus:outline-none focus:border-accent resize-none"
        />
        <div className="flex items-center justify-between">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={blocking}
              onChange={(e) => setBlocking(e.target.checked)}
              className="accent-danger"
            />
            <span>阻断通过</span>
          </label>
          <button
            type="button"
            disabled={!comment.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
            className="h-7 px-3 text-[11px] font-medium text-on-accent bg-accent hover:bg-accent-hover disabled:opacity-50 rounded cursor-pointer"
          >
            {createMutation.isPending ? '提交中…' : '提交问题'}
          </button>
        </div>
      </div>

      {issues.length === 0 ? (
        <div className="py-4 text-center text-[11px] text-ink-3">暂无审核问题</div>
      ) : (
        <div className="space-y-3">
          {manualIssues.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-medium text-ink-3">
                <span>人工问题</span>
                <span className="font-mono-tabular">{manualIssues.length}</span>
              </div>
              {manualIssues.map(renderIssue)}
            </div>
          )}
          {qualityIssues.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-medium text-ink-3">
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
