import { useRef, useState } from 'react';
import { Check, MapPin, Undo2, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { issuesApi } from '../api/endpoints';
import { useToastStore } from '../stores/toastStore';
import type { PolygonFeature, ReviewIssue } from '../types/api';

const CATEGORY_LABELS: Record<string, string> = {
  wrong_class: '类别有误',
  boundary: '边界问题',
  missing: '漏画',
  extra: '多画',
  other: '其他',
};

const STATUS_META: Record<ReviewIssue['status'], { label: string; cls: string }> = {
  open: { label: '待整改', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  fixed: { label: '待复核', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  resolved: { label: '已解决', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  cancelled: { label: '已取消', cls: 'bg-zinc-100 text-zinc-500 border-zinc-200' },
};

function centroidOf(feature: PolygonFeature | null | undefined): [number, number] | null {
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

/** 单个待整改问题的处理说明输入框（每条独立状态）。 */
function IssueFixForm({ issueId }: { issueId: string }) {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);
  const [note, setNote] = useState('');

  const fixMutation = useMutation({
    mutationFn: () => issuesApi.fix(issueId, note.trim()),
    onSuccess: () => {
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['issues'] });
      pushToast('success', '已送复核', '审核员将确认整改结果');
    },
    onError: (err) => {
      pushToast('error', '提交失败', err instanceof Error ? err.message : '请重试');
    },
  });

  return (
    <div className="flex items-center gap-1.5">
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={500}
        placeholder="处理说明（必填）"
        className="flex-1 min-w-0 h-7 px-2 text-[11px] leading-normal bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965]"
      />
      <button
        type="button"
        disabled={!note.trim() || fixMutation.isPending}
        onClick={() => fixMutation.mutate()}
        className="shrink-0 h-7 px-2 text-[11px] font-medium text-white bg-[#1B4965] hover:bg-[#153A50] disabled:opacity-50 rounded cursor-pointer"
      >
        送复核
      </button>
    </div>
  );
}

interface ReviewIssuesPanelProps {
  taskId: string;
  mode: 'review' | 'edit';
  selectedFeature?: PolygonFeature | null;
  cursorLngLat?: [number, number] | null;
  onLocate: (issue: ReviewIssue) => void;
}

/**
 * [扩展] 图斑级审核问题面板（契约 §4.10）：
 * 审核模式（审核工作台）：选图斑或移动鼠标定位 → 提交问题；fixed 后可确认解决/退回/取消。
 * 编辑模式（调查员编辑器）：点问题定位 → 填处理说明 → 送复核。
 */
export function ReviewIssuesPanel({
  taskId,
  mode,
  selectedFeature,
  cursorLngLat,
  onLocate,
}: ReviewIssuesPanelProps) {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);

  const issuesQuery = useQuery({
    queryKey: ['issues', taskId],
    queryFn: () => issuesApi.list(taskId),
    enabled: Boolean(taskId),
    refetchInterval: 15_000,
  });
  const issues = issuesQuery.data ?? [];
  const unresolved = issues.filter((i) => i.status === 'open' || i.status === 'fixed').length;

  const [category, setCategory] = useState('wrong_class');
  const [comment, setComment] = useState('');
  const [blocking, setBlocking] = useState(true);

  // 记住鼠标最后停留的位置：用户把鼠标从地图移到"提交"按钮时位置不会丢
  const lastPointRef = useRef<[number, number] | null>(null);
  if (cursorLngLat) {
    lastPointRef.current = cursorLngLat;
  }

  const createMutation = useMutation({
    mutationFn: () => {
      const point = centroidOf(selectedFeature) ?? lastPointRef.current;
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
      pushToast('success', '问题已取消');
    },
    onError: (err) => {
      pushToast('error', '操作失败', err instanceof Error ? err.message : '请重试');
    },
  });

  const anchorDesc = (issue: ReviewIssue) =>
    issue.feature_id
      ? `图斑 ${issue.feature_id.slice(0, 8)}… · v${issue.version}`
      : `地图定位 · v${issue.version}`;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="text-[11px] font-semibold text-[#18181B]">
          审核问题
          {unresolved > 0 && (
            <span className="ml-1.5 text-rose-700 font-mono-tabular">{unresolved} 未解决</span>
          )}
        </div>
      </div>

      {mode === 'review' && (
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
            {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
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
      )}

      {issues.length === 0 ? (
        <div className="py-4 text-center text-[11px] text-[#A1A1AA]">暂无审核问题</div>
      ) : (
        <div className="space-y-2">
          {issues.map((issue) => {
            const meta = STATUS_META[issue.status];
            return (
              <div key={issue.id} className="rounded border border-[#E4E7EC] bg-white p-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#18181B]">
                    {CATEGORY_LABELS[issue.category] ?? issue.category}
                    {issue.blocking && (
                      <span className="ml-1 text-[10px] text-rose-600">阻断</span>
                    )}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded text-[10px] border ${meta.cls}`}>
                    {meta.label}
                  </span>
                </div>
                <div className="text-[11px] text-[#3F3F46] leading-snug break-words">
                  {issue.comment}
                </div>
                {issue.fix_note && (
                  <div className="text-[10.5px] text-[#64748B] leading-snug">
                    整改：{issue.fix_note}（v{issue.fixed_version}）
                  </div>
                )}
                <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#A1A1AA]">
                  <span>{anchorDesc(issue)}</span>
                  <span>{issue.raised_by.username}</span>
                </div>
                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onLocate(issue)}
                    className="inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium text-[#1B4965] bg-white border border-[#1B4965]/30 rounded hover:bg-[#1B4965]/6 cursor-pointer"
                  >
                    <MapPin className="w-3 h-3" />
                    <span>定位</span>
                  </button>
                  {mode === 'edit' && issue.status === 'open' && (
                    <IssueFixForm issueId={issue.id} />
                  )}
                  {mode === 'review' && issue.status === 'fixed' && (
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
                  {mode === 'review' && (issue.status === 'open' || issue.status === 'fixed') && (
                    <button
                      type="button"
                      disabled={cancelMutation.isPending}
                      onClick={() => cancelMutation.mutate(issue.id)}
                      className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-[#52525B] bg-white border border-[#D0D5DD] rounded hover:bg-[#F1F3F5] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>取消</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
