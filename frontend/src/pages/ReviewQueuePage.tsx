import { Fragment, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileSearch,
  MessageSquareWarning,
  Search,
  XCircle,
} from 'lucide-react';
import { issuesApi, tasksApi } from '../api/endpoints';
import { useI18n } from '../i18n/translations';
import type { BBox, ReviewIssue, Task } from '../types/api';
import { useAuthStore } from '../stores/authStore';

type IssueSource = 'manual' | 'quality_gate';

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

/** 锚定图斑的模型置信度；无锚定图斑（如占比类自检规则）时后端给 null。 */
function formatIssueConfidence(confidence: number | null | undefined): string {
  if (confidence === null || confidence === undefined) return '人工图斑';
  return `置信度 ${(confidence * 100).toFixed(0)}%`;
}

interface TaskIssueQueueProps {
  taskId: string;
  taskName: string;
  onOpenWorkspace: () => void;
}

/**
 * 任务行展开的问题抽屉：人工问题 / 系统自检分开计数、分开列表，
 * 自检列表可按锚定图斑的模型置信度升序查看（先看最没把握的）。
 * 只读展示，处理动作仍在审核工作台内完成。
 */
function TaskIssueQueue({ taskId, taskName, onOpenWorkspace }: TaskIssueQueueProps) {
  const [source, setSource] = useState<IssueSource>('manual');
  const [sortByConfidence, setSortByConfidence] = useState(false);

  const countsQuery = useQuery({
    queryKey: ['issueCounts', taskId],
    queryFn: () => issuesApi.counts(taskId),
    enabled: Boolean(taskId),
  });

  const issuesQuery = useQuery({
    queryKey: ['issues', taskId, source, sortByConfidence ? 'confidence' : 'recent'],
    queryFn: () =>
      issuesApi.list(taskId, {
        source,
        sort: sortByConfidence ? 'confidence' : undefined,
      }),
    enabled: Boolean(taskId),
  });

  const counts = countsQuery.data ?? {};
  const manualCount = counts.manual ?? 0;
  const qualityCount = counts.quality_gate ?? 0;
  const issues = issuesQuery.data ?? [];
  const isSelfCheck = source === 'quality_gate';

  const tabCls = (active: boolean) =>
    `px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
      active ? 'bg-white text-[#111827] shadow-xs' : 'text-[#475569] hover:text-[#111827]'
    }`;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] font-semibold text-[#18181B]">
          <span>审核问题</span>
          <span className="font-normal text-[#71717A]">· {taskName}</span>
        </div>
        <button
          type="button"
          onClick={onOpenWorkspace}
          className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-[#1B4965] bg-white border border-[#1B4965]/30 rounded hover:bg-[#1B4965]/6 cursor-pointer"
        >
          <span>打开审核工作台</span>
          <ArrowRight className="w-3 h-3" />
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-0.5 bg-[#E9EEF3] rounded">
          <button type="button" onClick={() => setSource('manual')} className={tabCls(!isSelfCheck)}>
            待处理人工问题 ({manualCount})
          </button>
          <button
            type="button"
            onClick={() => setSource('quality_gate')}
            className={tabCls(isSelfCheck)}
          >
            系统自检 ({qualityCount})
          </button>
        </div>

        <label className="inline-flex items-center gap-1.5 text-[11px] text-[#3F3F46] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={sortByConfidence}
            onChange={(e) => setSortByConfidence(e.target.checked)}
            className="accent-[#1B4965]"
          />
          <span>按置信度排序（低 → 高）</span>
        </label>
      </div>

      {issuesQuery.isLoading ? (
        <div className="py-6 text-center text-[11px] text-[#A1A1AA]">正在加载问题…</div>
      ) : issuesQuery.isError ? (
        <div className="py-6 text-center text-[11px] text-rose-700">
          问题加载失败
          <button
            type="button"
            onClick={() => void issuesQuery.refetch()}
            className="ml-2 underline underline-offset-2 cursor-pointer"
          >
            重试
          </button>
        </div>
      ) : issues.length === 0 ? (
        <div className="py-6 px-4 text-center text-[11px] leading-relaxed text-[#A1A1AA]">
          {isSelfCheck
            ? '还没有运行基期自检。到任务流水线页点『运行自检』，结果会出现在这里。'
            : '当前没有人工提出的审核问题。审核时可在工作台右侧「审核问题」中提交。'}
        </div>
      ) : (
        <div className="space-y-2">
          {issues.map((issue) => {
            const closed = issue.status === 'resolved' || issue.status === 'cancelled';
            const severity = issue.severity ?? 'info';
            const severityMeta = ISSUE_SEVERITY_META[severity];
            const statusMeta = ISSUE_STATUS_META[issue.status];
            return (
              <div
                key={issue.id}
                className={`rounded border border-[#E4E7EC] bg-white p-2.5 space-y-1.5 ${
                  closed ? 'opacity-60' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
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
                          <span className="font-mono-tabular text-[10px] text-[#71717A]">
                            {issue.rule_code}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="text-[11px] font-medium text-[#18181B]">
                          {ISSUE_CATEGORY_LABELS[issue.category] ?? issue.category}
                        </span>
                        {issue.blocking && (
                          <span className="text-[10px] font-medium text-rose-600">阻断</span>
                        )}
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono-tabular text-[10px] text-[#71717A]">
                      {formatIssueConfidence(issue.confidence)}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded text-[10px] border ${statusMeta.cls}`}>
                      {statusMeta.label}
                    </span>
                  </div>
                </div>

                <div className="text-[11px] text-[#3F3F46] leading-snug break-words">
                  {issue.comment}
                </div>

                <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#A1A1AA]">
                  <span>
                    {issue.feature_id
                      ? `图斑 ${issue.feature_id.slice(0, 8)}… · v${issue.version}`
                      : `地图定位 · v${issue.version}`}
                  </span>
                  <span>{isSelfCheck ? '基期自检' : issue.raised_by.username}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type ReviewBucket = 'unreviewed' | 'rejected' | 'my_audited' | 'done';

function formatBBoxCompact(bbox: BBox | null): string {
  if (!bbox) return '—';
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return `${minLng.toFixed(3)}°E–${maxLng.toFixed(3)}°E, ${minLat.toFixed(3)}°N–${maxLat.toFixed(3)}°N`;
}

function formatDateTimeShort(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

function isUnreviewedTask(task: Task): boolean {
  if (task.status !== 'reviewing') return false;
  return !task.last_review || task.last_review.action === 'submit';
}

function isRejectedAwaitingFix(task: Task): boolean {
  return task.status === 'reviewing' && task.last_review?.action === 'reject';
}

function getAuditBadge(task: Task): { label: string; color: string } {
  if (task.status === 'done') {
    return { label: '已通过归档', color: '#15803D' };
  }
  if (task.status === 'reviewing') {
    if (task.last_review?.action === 'submit') {
      return { label: '已送审 · 待审核', color: '#1B4965' };
    }
    if (task.last_review?.action === 'reject') {
      return { label: '已驳回 · 待修改', color: '#BE123C' };
    }
    return { label: '待初审', color: '#0F766E' };
  }
  return { label: '未进入审阅', color: '#94A3B8' };
}

export function ReviewQueuePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const { lang, t } = useI18n();

  const [bucket, setBucket] = useState<ReviewBucket>('unreviewed');
  const [keyword, setKeyword] = useState('');
  const [sort, setSort] = useState<'deadline_asc' | 'updated_desc'>('deadline_asc');
  // 当前展开问题抽屉的任务（同一时刻只展开一行）
  const [issueTaskId, setIssueTaskId] = useState<string | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['reviews', 'queue', user?.id],
    queryFn: () => tasksApi.list({ page: 1, page_size: 100 }),
    enabled: Boolean(user),
  });

  const allTasks = tasksQuery.data?.items ?? [];

  // Scope strictly to auditable / archived tasks (status reviewing or done)
  const auditableTasks = useMemo(
    () => allTasks.filter((t) => t.status === 'reviewing' || t.status === 'done'),
    [allTasks],
  );

  const counts = useMemo(() => {
    let unreviewed = 0;
    let rejected = 0;
    let myAudited = 0;
    let done = 0;
    for (const t of auditableTasks) {
      if (isUnreviewedTask(t)) unreviewed += 1;
      if (isRejectedAwaitingFix(t)) rejected += 1;
      if (
        user &&
        t.last_review &&
        t.last_review.by.id === user.id &&
        (t.last_review.action === 'approve' || t.last_review.action === 'reject')
      ) {
        myAudited += 1;
      }
      if (t.status === 'done') done += 1;
    }
    return { unreviewed, rejected, myAudited, done };
  }, [auditableTasks, user]);

  const unreviewedList = useMemo(
    () =>
      auditableTasks
        .filter(isUnreviewedTask)
        .sort((a, b) => (a.deadline ?? '9999-12-31').localeCompare(b.deadline ?? '9999-12-31')),
    [auditableTasks],
  );

  const visibleTasks = useMemo(() => {
    let list = auditableTasks.filter((t) => {
      if (bucket === 'unreviewed') return isUnreviewedTask(t);
      if (bucket === 'rejected') return isRejectedAwaitingFix(t);
      if (bucket === 'my_audited') {
        return Boolean(
          user &&
            t.last_review &&
            t.last_review.by.id === user.id &&
            (t.last_review.action === 'approve' || t.last_review.action === 'reject'),
        );
      }
      return t.status === 'done';
    });

    if (keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(kw) ||
          (t.assignee ?? '').toLowerCase().includes(kw) ||
          t.owner.username.toLowerCase().includes(kw) ||
          (t.last_review?.comment ?? '').toLowerCase().includes(kw),
      );
    }

    return [...list].sort((a, b) => {
      if (sort === 'deadline_asc') {
        return (a.deadline ?? '9999-12-31').localeCompare(b.deadline ?? '9999-12-31');
      }
      return b.updated_at.localeCompare(a.updated_at);
    });
  }, [auditableTasks, bucket, keyword, sort, user]);

  const tabs: Array<{ id: ReviewBucket; label: string; count: number; emphasize?: boolean }> = [
    { id: 'unreviewed', label: t('bucket_unreviewed'), count: counts.unreviewed, emphasize: true },
    { id: 'rejected', label: t('bucket_rejected'), count: counts.rejected },
    { id: 'my_audited', label: t('bucket_my_audited'), count: counts.myAudited },
    { id: 'done', label: t('bucket_done'), count: counts.done },
  ];

  const firstUnreviewed = unreviewedList[0] ?? null;

  return (
    <div className="max-w-[1680px] mx-auto px-5 lg:px-8 py-5">
      {/* Header Row: Title + Audit Summary Counts + Direct Start Button */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="text-[18px] font-semibold tracking-tight text-[#18181B]">
            {t('reviews_title')}
          </h1>
          <span className="text-xs text-[#71717A]">
            {lang === 'en' ? (
              <>
                <strong className="font-mono-tabular text-[#1B4965] font-semibold">
                  {counts.unreviewed}
                </strong>{' '}
                unreviewed · <span className="font-mono-tabular text-[#52525B]">{counts.rejected}</span>{' '}
                rejected · <span className="font-mono-tabular text-[#52525B]">{counts.myAudited}</span>{' '}
                audited by me
              </>
            ) : (
              <>
                当前{' '}
                <strong className="font-mono-tabular text-[#1B4965] font-semibold">
                  {counts.unreviewed}
                </strong>{' '}
                项未审核，
                <span className="font-mono-tabular text-[#52525B]">{counts.rejected}</span> 项已驳回待改，
                <span className="font-mono-tabular text-[#52525B]">{counts.myAudited}</span> 项由我审结
              </>
            )}
          </span>
        </div>

        {firstUnreviewed && (
          <button
            type="button"
            onClick={() => navigate(`/reviews/${firstUnreviewed.id}`)}
            className="inline-flex items-center justify-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSearch className="w-3.5 h-3.5" />
            <span>
              {t('start_review_queue')} ({counts.unreviewed})
            </span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Audit Queue Tabs */}
      <div className="mt-4 border-b border-[#E4E7EC] flex items-center gap-7 overflow-x-auto">
        {tabs.map((tab) => {
          const active = bucket === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setBucket(tab.id)}
              className={`pb-2.5 text-[13px] border-b-2 -mb-px whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'border-[#1B4965] text-[#18181B] font-medium'
                  : 'border-transparent text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`ml-1.5 font-mono-tabular text-[11.5px] ${
                  tab.emphasize && tab.count > 0
                    ? 'text-[#1B4965] font-semibold'
                    : 'text-[#71717A]'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filter & Sort Row */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative w-full sm:w-80">
          <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('search_reviews')}
            className="w-full h-8 pl-8 pr-3 text-xs leading-normal bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965]"
          />
        </div>

        <select
          aria-label="Sort review queue"
          value={sort}
          onChange={(e) => setSort(e.target.value as 'deadline_asc' | 'updated_desc')}
          className="h-8 px-2.5 text-xs leading-normal bg-white border border-[#D0D5DD] rounded text-[#18181B] focus:outline-none focus:border-[#1B4965] cursor-pointer"
        >
          <option value="deadline_asc">{t('sort_deadline_first')}</option>
          <option value="updated_desc">{t('sort_updated_desc')}</option>
        </select>
      </div>

      {/* Audit Queue Table */}
      <div className="mt-3.5">
        {tasksQuery.isLoading ? (
          <div className="bg-white border border-[#E4E7EC] rounded divide-y divide-[#F1F3F5]">
            {[1, 2, 3].map((n) => (
              <div key={n} className="px-4 py-4 flex items-center justify-between animate-pulse">
                <div className="space-y-2 w-1/2">
                  <div className="h-3.5 bg-zinc-200 rounded w-2/3" />
                  <div className="h-3 bg-zinc-100 rounded w-full" />
                </div>
                <div className="h-3.5 bg-zinc-100 rounded w-24" />
              </div>
            ))}
          </div>
        ) : tasksQuery.isError ? (
          <div className="bg-white border border-rose-200 rounded px-6 py-8 text-center">
            <AlertCircle className="w-5 h-5 text-rose-600 mx-auto mb-2" />
            <div className="text-sm font-medium text-[#18181B]">审核队列加载失败</div>
            <button
              type="button"
              onClick={() => tasksQuery.refetch()}
              className="mt-3 h-8 px-3.5 text-xs font-medium text-[#1B4965] border border-[#1B4965]/30 rounded hover:bg-[#1B4965]/5 cursor-pointer"
            >
              重新加载
            </button>
          </div>
        ) : visibleTasks.length === 0 ? (
          <div className="bg-white border border-[#E4E7EC] rounded px-6 py-14 text-center">
            <div className="text-sm font-medium text-[#18181B]">
              {bucket === 'unreviewed'
                ? '当前没有待审核的调查成果'
                : bucket === 'rejected'
                  ? '暂无已驳回待修改的任务'
                  : bucket === 'my_audited'
                    ? '你尚未完成过审核记录'
                    : '暂无已通过归档的任务'}
            </div>
            <p className="text-xs text-[#71717A] mt-1">
              {bucket === 'unreviewed'
                ? '调查员在地图修正并点击“提交审核”后，任务将自动进入此列表。'
                : '可切换上方分组查看其他审核阶段的任务。'}
            </p>
          </div>
        ) : (
          <div className="bg-white border border-[#E4E7EC] rounded overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#FAFAFB] border-b border-[#E4E7EC] text-[11.5px] font-medium text-[#52525B]">
                    <th className="py-2.5 pl-4 pr-3 w-[38%]">待审测区与送审说明</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">审核状态</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">版本</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">送审人 / 动态时间</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">测区影像与截止</th>
                    <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F3F5] text-[13px]">
                  {visibleTasks.map((task) => {
                    const badge = getAuditBadge(task);
                    const unreviewed = isUnreviewedTask(task);
                    const rejected = isRejectedAwaitingFix(task);

                    return (
                      <Fragment key={task.id}>
                      <tr
                        className="hover:bg-[#FAFAFB] transition-colors align-top"
                      >
                        <td className="py-3.5 pl-4 pr-3">
                          <div className="font-medium text-[#18181B] leading-snug">
                            <button
                              type="button"
                              onClick={() => navigate(`/reviews/${task.id}`)}
                              className="text-left hover:text-[#1B4965] hover:underline underline-offset-2 cursor-pointer"
                            >
                              {task.name}
                            </button>
                          </div>

                          {task.last_review ? (
                            <div
                              className={`text-xs mt-1 leading-relaxed line-clamp-2 max-w-[560px] ${
                                task.last_review.action === 'reject'
                                  ? 'text-rose-700'
                                  : task.last_review.action === 'approve'
                                    ? 'text-emerald-800'
                                    : 'text-[#3F3F46]'
                              }`}
                            >
                              <span className="font-medium">
                                {task.last_review.action === 'submit'
                                  ? '送审说明：'
                                  : task.last_review.action === 'reject'
                                    ? '上次驳回意见：'
                                    : '终审意见：'}
                              </span>
                              {task.last_review.comment ?? '无附加说明'}
                            </div>
                          ) : (
                            <div className="text-xs text-[#71717A] mt-1 line-clamp-1 max-w-[560px]">
                              AI 自动分割已完成，尚未提交附注说明
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#18181B]">
                            <span
                              className="w-1.5 h-1.5 rounded-[1px] shrink-0"
                              style={{ backgroundColor: badge.color }}
                              aria-hidden="true"
                            />
                            <span>{badge.label}</span>
                          </div>
                          {task.last_review && (
                            <div className="mt-1 text-[11px] text-[#71717A] inline-flex items-center gap-1">
                              {task.last_review.action === 'approve' && (
                                <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                              )}
                              {task.last_review.action === 'reject' && (
                                <XCircle className="w-3 h-3 text-rose-700" />
                              )}
                              {task.last_review.action === 'submit' && (
                                <Clock className="w-3 h-3 text-[#1B4965]" />
                              )}
                              <span>
                                {task.last_review.by.username}
                              </span>
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-3 text-right whitespace-nowrap font-mono-tabular text-xs font-medium text-[#18181B]">
                          v{task.current_version}
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="text-xs text-[#18181B]">
                            {task.assignee ?? task.owner.username}
                            <span className="text-[#D4D4D8] mx-1.5">/</span>
                            <span className="font-mono-tabular text-[11px] text-[#71717A]">
                              {task.owner.username}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#71717A] mt-0.5">
                            {formatDateTimeShort(task.last_review?.at ?? task.updated_at)}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <div className="text-xs font-mono-tabular text-[#18181B]">
                            {task.image_count} 景 · 截止 {task.deadline ?? '未定'}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#71717A] mt-0.5">
                            {formatBBoxCompact(task.bbox)}
                          </div>
                        </td>

                        <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2.5">
                            <button
                              type="button"
                              aria-expanded={issueTaskId === task.id}
                              onClick={() =>
                                setIssueTaskId((current) => (current === task.id ? null : task.id))
                              }
                              className={`inline-flex items-center gap-1 text-xs cursor-pointer ${
                                issueTaskId === task.id
                                  ? 'text-[#1B4965] font-medium'
                                  : 'text-[#52525B] hover:text-[#1B4965]'
                              }`}
                            >
                              <MessageSquareWarning className="w-3.5 h-3.5" />
                              <span>问题</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate(`/tasks/${task.id}/stats`)}
                              className="text-xs text-[#52525B] hover:text-[#1B4965] cursor-pointer"
                            >
                              {t('nav_stats')}
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate(`/reviews/${task.id}`)}
                              className={`inline-flex items-center gap-1 h-7 px-3 text-xs font-medium rounded transition-colors cursor-pointer ${
                                unreviewed
                                  ? 'bg-[#1B4965] hover:bg-[#153A50] text-white'
                                  : rejected
                                    ? 'bg-white border border-[#D0D5DD] hover:bg-[#F7F8FA] text-[#18181B]'
                                    : 'text-[#1B4965] hover:underline underline-offset-2 px-1'
                              }`}
                            >
                              <span>
                                {unreviewed
                                  ? t('btn_start_review')
                                  : rejected
                                    ? t('btn_recheck')
                                    : t('btn_view_archive')}
                              </span>
                            </button>
                          </div>
                        </td>
                      </tr>
                      {issueTaskId === task.id && (
                        <tr className="bg-[#FAFAFB]">
                          <td colSpan={6} className="px-4 pt-1 pb-4">
                            <div className="rounded border border-[#E4E7EC] bg-white p-3">
                              <TaskIssueQueue
                                taskId={task.id}
                                taskName={task.name}
                                onOpenWorkspace={() => navigate(`/reviews/${task.id}`)}
                              />
                            </div>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
