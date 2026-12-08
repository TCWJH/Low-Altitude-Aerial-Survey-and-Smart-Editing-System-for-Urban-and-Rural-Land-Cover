import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LayoutGrid,
  List,
  Plus,
  Search,
  Trash2,
  X,
  AlertCircle,
} from 'lucide-react';
import { tasksApi } from '../api/endpoints';
import {
  TASK_STATUS_META,
  TASK_STATUS_ORDER,
  canDeleteTask,
  canEditTaskPolygons,
  canReviewTask,
  canViewTaskPolygons,
} from '../constants/landCover';
import { ApiError, type BBox, type Task, type TaskStatus } from '../types/api';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import { CreateTaskModal } from '../components/CreateTaskModal';

const STATUS_SWATCH_COLOR: Record<TaskStatus, string> = {
  pending: '#94A3B8',
  uploading: '#2563EB',
  inferring: '#D97706',
  reviewing: '#0F766E',
  done: '#15803D',
  failed: '#BE123C',
};

function formatBBoxCompact(bbox: BBox | null): string {
  if (!bbox) return '—';
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return `${minLng.toFixed(3)}°E–${maxLng.toFixed(3)}°E, ${minLat.toFixed(3)}°N–${maxLat.toFixed(3)}°N`;
}

function formatDateTimeShort(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

export function TaskListPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const pushToast = useToastStore((s) => s.push);
  const { t, statusLabel } = useI18n();

  const [keyword, setKeyword] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<TaskStatus | 'all'>('all');
  const [onlyMine, setOnlyMine] = useState(false);
  const [onlyAssigned, setOnlyAssigned] = useState(false);
  const [sort, setSort] = useState<'created_at_desc' | 'deadline_asc'>('created_at_desc');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [createOpen, setCreateOpen] = useState(false);
  const [inspectTask, setInspectTask] = useState<Task | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Task | null>(null);

  const queryParams = useMemo(
    () => ({
      page: 1,
      page_size: 50,
      status: selectedStatus === 'all' ? undefined : [selectedStatus],
      keyword: keyword.trim() || undefined,
      mine: onlyMine ? true : undefined,
      assigned: onlyAssigned ? true : undefined,
      sort,
    }),
    [selectedStatus, keyword, onlyMine, onlyAssigned, sort],
  );

  const allVisibleQuery = useQuery({
    queryKey: ['tasks', 'summary', user?.id],
    queryFn: () => tasksApi.list({ page: 1, page_size: 100 }),
    enabled: Boolean(user),
  });

  const tasksQuery = useQuery({
    queryKey: ['tasks', 'list', user?.id, queryParams],
    queryFn: () => tasksApi.list(queryParams),
    enabled: Boolean(user),
  });

  const deleteMutation = useMutation({
    mutationFn: (taskId: string) => tasksApi.remove(taskId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      pushToast('success', '已删除任务', deleteTarget?.name);
      if (inspectTask?.id === deleteTarget?.id) {
        setInspectTask(null);
      }
      setDeleteTarget(null);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        pushToast('error', '无法删除任务', err.message);
      } else {
        pushToast('error', '删除任务失败');
      }
      setDeleteTarget(null);
    },
  });

  const statusCounts = useMemo(() => {
    const items = allVisibleQuery.data?.items ?? [];
    const counts: Record<TaskStatus | 'all', number> = {
      all: items.length,
      pending: 0,
      uploading: 0,
      inferring: 0,
      reviewing: 0,
      done: 0,
      failed: 0,
    };
    items.forEach((t) => {
      counts[t.status] += 1;
    });
    return counts;
  }, [allVisibleQuery.data]);

  const tasks = tasksQuery.data?.items ?? [];

  return (
    <div className="max-w-[1680px] mx-auto px-5 lg:px-8 py-5">
      {/* Sober, compact page title + primary action */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="text-[18px] font-semibold tracking-tight text-[#18181B]">
            {t('tasks_title')}
          </h1>
          <span className="text-xs font-mono-tabular text-[#71717A]">
            {statusCounts.all} {t('items_unit')}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center justify-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t('new_task')}</span>
        </button>
      </div>

      {/* Architectural inline status tabs with counts (replaces generic AI KPI cards) */}
      <div className="mt-4 border-b border-[#E4E7EC] flex items-center gap-6 overflow-x-auto">
        <button
          type="button"
          onClick={() => setSelectedStatus('all')}
          className={`pb-2.5 text-[13px] border-b-2 -mb-px whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            selectedStatus === 'all'
              ? 'border-[#1B4965] text-[#18181B] font-medium'
              : 'border-transparent text-[#52525B] hover:text-[#18181B]'
          }`}
        >
          {t('all')}
          <span className="ml-1.5 font-mono-tabular text-[11.5px] text-[#71717A]">
            {statusCounts.all}
          </span>
        </button>

        {TASK_STATUS_ORDER.map((st) => {
          const active = selectedStatus === st;
          return (
            <button
              key={st}
              type="button"
              onClick={() => setSelectedStatus(st)}
              className={`pb-2.5 text-[13px] border-b-2 -mb-px whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'border-[#1B4965] text-[#18181B] font-medium'
                  : 'border-transparent text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              {statusLabel(st)}
              <span className="ml-1.5 font-mono-tabular text-[11.5px] text-[#71717A]">
                {statusCounts[st]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Unified single-row query toolbar with consistent h-8 geometry (zero clipping) */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('search_tasks')}
              className="w-full h-8 pl-8 pr-3 text-xs leading-normal bg-white border border-[#D0D5DD] rounded focus:outline-none focus:border-[#1B4965]"
            />
          </div>

          {user && user.role !== 'surveyor' && (
            <label className="inline-flex items-center gap-1.5 h-8 px-2.5 bg-white border border-[#D0D5DD] rounded text-xs text-[#3F3F46] cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={onlyMine}
                onChange={(e) => setOnlyMine(e.target.checked)}
                className="accent-[#1B4965]"
              />
              <span>{t('only_mine')}</span>
            </label>
          )}

          <label className="inline-flex items-center gap-1.5 h-8 px-2.5 bg-white border border-[#D0D5DD] rounded text-xs text-[#3F3F46] cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={onlyAssigned}
              onChange={(e) => setOnlyAssigned(e.target.checked)}
              className="accent-[#1B4965]"
            />
            <span>分配给我</span>
          </label>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            aria-label="Sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as 'created_at_desc' | 'deadline_asc')}
            className="h-8 px-2.5 text-xs leading-normal bg-white border border-[#D0D5DD] rounded text-[#18181B] focus:outline-none focus:border-[#1B4965] cursor-pointer"
          >
            <option value="created_at_desc">{t('sort_created')}</option>
            <option value="deadline_asc">{t('sort_deadline')}</option>
          </select>

          <div className="inline-flex items-center h-8 bg-white border border-[#D0D5DD] rounded overflow-hidden">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`h-full px-2.5 inline-flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === 'table'
                  ? 'bg-[#F1F3F5] text-[#18181B]'
                  : 'text-[#71717A] hover:text-[#18181B]'
              }`}
              title="表格视图"
              aria-label="表格视图"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <span className="w-px h-4 bg-[#E4E7EC]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`h-full px-2.5 inline-flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === 'grid'
                  ? 'bg-[#F1F3F5] text-[#18181B]'
                  : 'text-[#71717A] hover:text-[#18181B]'
              }`}
              title="卡片视图"
              aria-label="卡片视图"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="mt-3.5">
        {tasksQuery.isLoading ? (
          <div className="bg-white border border-[#E4E7EC] rounded divide-y divide-[#F1F3F5]">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="px-4 py-3.5 flex items-center justify-between animate-pulse">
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
            <div className="text-sm font-medium text-[#18181B]">任务列表加载失败</div>
            <p className="text-xs text-[#71717A] mt-1">
              {(tasksQuery.error as Error)?.message ?? '请稍后重试'}
            </p>
            <button
              type="button"
              onClick={() => tasksQuery.refetch()}
              className="mt-3 h-8 px-3.5 text-xs font-medium text-[#1B4965] border border-[#1B4965]/30 rounded hover:bg-[#1B4965]/5 cursor-pointer"
            >
              重新加载
            </button>
          </div>
        ) : tasks.length === 0 ? (
          <div className="bg-white border border-[#E4E7EC] rounded px-6 py-12 text-center">
            <div className="text-sm font-medium text-[#18181B]">暂无匹配的调查任务</div>
            <p className="text-xs text-[#71717A] mt-1">可调整筛选条件或新建调查任务。</p>
            <div className="mt-4 flex items-center justify-center gap-2">
              {(selectedStatus !== 'all' || keyword || onlyMine) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedStatus('all');
                    setKeyword('');
                    setOnlyMine(false);
                  }}
                  className="h-8 px-3 text-xs font-medium text-[#3F3F46] border border-[#D0D5DD] rounded hover:bg-[#F7F8FA] cursor-pointer"
                >
                  清除筛选
                </button>
              )}
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="h-8 px-3.5 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded cursor-pointer"
              >
                新建任务
              </button>
            </div>
          </div>
        ) : viewMode === 'table' ? (
          <div className="bg-white border border-[#E4E7EC] rounded overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#FAFAFB] border-b border-[#E4E7EC] text-[11.5px] font-medium text-[#52525B]">
                    <th className="py-2.5 pl-4 pr-3 w-[36%]">{t('col_task')}</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">{t('col_status')}</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">{t('col_version')}</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">{t('col_extent')}</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">{t('col_owner')}</th>
                    <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">{t('col_action')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F3F5] text-[13px]">
                  {tasks.map((task) => {
                    const st = TASK_STATUS_META[task.status];
                    const mapAccessible = canViewTaskPolygons(task);
                    const deletable = canDeleteTask(task, user);

                    return (
                      <tr
                        key={task.id}
                        className="hover:bg-[#FAFAFB] transition-colors align-top"
                      >
                        <td className="py-3 pl-4 pr-3">
                          <div className="font-medium text-[#18181B] leading-snug">
                            <button
                              type="button"
                              onClick={() =>
                                mapAccessible
                                  ? navigate(
                                      !canEditTaskPolygons(task, user) && canReviewTask(task, user)
                                        ? `/reviews/${task.id}`
                                        : `/tasks/${task.id}/edit`,
                                    )
                                  : navigate(`/tasks/${task.id}/upload`)
                              }
                              className="text-left hover:text-[#1B4965] hover:underline underline-offset-2 cursor-pointer"
                            >
                              {task.name}
                            </button>
                          </div>
                          {task.description && (
                            <div className="text-xs text-[#71717A] mt-0.5 line-clamp-1 max-w-[540px]">
                              {task.description}
                            </div>
                          )}
                          {task.last_review && (
                            <div
                              className={`text-[11.5px] mt-1 line-clamp-1 ${
                                task.last_review.action === 'reject'
                                  ? 'text-rose-700'
                                  : task.last_review.action === 'submit'
                                    ? 'text-[#1B4965]'
                                    : 'text-[#52525B]'
                              }`}
                            >
                              {task.last_review.action === 'reject'
                                ? `驳回（${task.last_review.by.username}）：${task.last_review.comment ?? ''}`
                                : task.last_review.action === 'submit'
                                  ? `待复审（${task.last_review.by.username}）：${task.last_review.comment ?? '已提交审核'}`
                                  : `终审通过（${task.last_review.by.username}）：${task.last_review.comment ?? ''}`}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-2 text-xs font-medium text-[#18181B]">
                            <span
                              className="w-1.5 h-1.5 rounded-[1px] shrink-0"
                              style={{ backgroundColor: STATUS_SWATCH_COLOR[task.status] }}
                              aria-hidden="true"
                            />
                            <span>{statusLabel(task.status)}</span>
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#A1A1AA] mt-0.5">
                            {formatDateTimeShort(task.updated_at)}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-right whitespace-nowrap font-mono-tabular text-xs text-[#18181B]">
                          {task.current_version > 0 ? `v${task.current_version}` : '—'}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="text-xs font-mono-tabular text-[#18181B]">
                            {task.image_count} {t('scenes_unit')}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#71717A] mt-0.5">
                            {formatBBoxCompact(task.bbox)}
                          </div>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="text-xs text-[#18181B]">
                            {task.assignee ?? task.owner.username}
                            <span className="text-[#D4D4D8] mx-1.5">/</span>
                            <span className="font-mono-tabular text-[11px] text-[#71717A]">
                              {task.owner.username}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#71717A] mt-0.5">
                            {task.deadline ?? '—'}
                          </div>
                        </td>

                        <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3 text-xs">
                            {mapAccessible ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      !canEditTaskPolygons(task, user) && canReviewTask(task, user)
                                        ? `/reviews/${task.id}`
                                        : `/tasks/${task.id}/edit`,
                                    )
                                  }
                                  className="font-medium text-[#1B4965] hover:underline underline-offset-2 cursor-pointer"
                                >
                                  {canEditTaskPolygons(task, user)
                                    ? t('action_edit_map')
                                    : canReviewTask(task, user)
                                      ? t('action_review_map')
                                      : t('action_view_map')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => navigate(`/tasks/${task.id}/stats`)}
                                  className="text-[#52525B] hover:text-[#1B4965] cursor-pointer"
                                >
                                  {t('nav_stats')}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => navigate(`/tasks/${task.id}/upload`)}
                                className="font-medium text-[#1B4965] hover:underline underline-offset-2 cursor-pointer"
                              >
                                {task.status === 'pending'
                                  ? t('action_upload_images')
                                  : task.status === 'uploading'
                                    ? t('action_start_infer')
                                    : task.status === 'inferring'
                                      ? t('action_view_progress')
                                      : t('action_retry_infer')}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => setInspectTask(task)}
                              className="text-[#52525B] hover:text-[#18181B] cursor-pointer"
                            >
                              {t('action_detail')}
                            </button>

                            {deletable && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(task)}
                                className="text-[#71717A] hover:text-rose-700 transition-colors cursor-pointer"
                                title="删除任务"
                                aria-label={`删除任务 ${task.name}`}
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
        ) : (
          /* Compact Grid View */
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {tasks.map((task) => {
              const st = TASK_STATUS_META[task.status];
              const mapAccessible = canViewTaskPolygons(task);
              const deletable = canDeleteTask(task, user);

              return (
                <article
                  key={task.id}
                  className="bg-white border border-[#E4E7EC] rounded p-4 flex flex-col justify-between gap-3 hover:border-[#C4CDD5] transition-colors"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-[14px] font-semibold text-[#18181B] leading-snug">
                        {task.name}
                      </h3>
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#3F3F46] whitespace-nowrap shrink-0">
                        <span
                          className="w-1.5 h-1.5 rounded-[1px]"
                          style={{ backgroundColor: STATUS_SWATCH_COLOR[task.status] }}
                        />
                        {st.label}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center gap-2 text-[11px] font-mono-tabular text-[#71717A]">
                      <span>{task.current_version > 0 ? `v${task.current_version}` : 'v0'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{task.image_count} 景影像</span>
                      <span aria-hidden="true">·</span>
                      <span>截止 {task.deadline ?? '未定'}</span>
                    </div>

                    {task.description && (
                      <p className="mt-2 text-xs text-[#52525B] leading-relaxed line-clamp-2">
                        {task.description}
                      </p>
                    )}

                    <div className="mt-3 pt-2.5 border-t border-[#F1F3F5] text-[11px] font-mono-tabular text-[#71717A] space-y-0.5">
                      <div>{formatBBoxCompact(task.bbox)}</div>
                      <div>
                        {task.assignee ?? '—'} ({task.owner.username})
                      </div>
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-[#F1F3F5] flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={() => setInspectTask(task)}
                      className="text-[#52525B] hover:text-[#18181B] cursor-pointer"
                    >
                      详情
                    </button>

                    <div className="flex items-center gap-3">
                      {deletable && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(task)}
                          className="text-[#71717A] hover:text-rose-700 cursor-pointer"
                          title="删除任务"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {mapAccessible ? (
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              !canEditTaskPolygons(task, user) && canReviewTask(task, user)
                                ? `/reviews/${task.id}`
                                : `/tasks/${task.id}/edit`,
                            )
                          }
                          className="font-medium text-[#1B4965] hover:underline underline-offset-2 cursor-pointer"
                        >
                          {canEditTaskPolygons(task, user)
                            ? t('action_edit_map')
                            : canReviewTask(task, user)
                              ? t('action_review_map')
                              : t('action_view_map')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => navigate(`/tasks/${task.id}/upload`)}
                          className="font-medium text-[#1B4965] hover:underline underline-offset-2 cursor-pointer"
                        >
                          {task.status === 'pending'
                            ? t('action_upload_images')
                            : task.status === 'uploading'
                              ? t('action_start_infer')
                              : task.status === 'inferring'
                                ? t('action_view_progress')
                                : t('action_retry_infer')}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Task Modal */}
      <CreateTaskModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => navigate(`/tasks/${created.id}/upload`)}
      />

      {/* Quick Metadata Inspection Drawer */}
      {inspectTask && (
        <div
          className="fixed inset-0 z-[1150] bg-zinc-950/25 flex justify-end"
          onClick={() => setInspectTask(null)}
        >
          <aside
            className="w-full max-w-[420px] bg-white h-full border-l border-[#E4E7EC] shadow-xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#E4E7EC] flex items-start justify-between gap-3">
              <div>
                <div className="text-[11px] font-mono-tabular text-[#71717A]">{inspectTask.id}</div>
                <h2 className="text-[15px] font-semibold text-[#18181B] mt-0.5 leading-snug">
                  {inspectTask.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setInspectTask(null)}
                className="p-1 text-[#71717A] hover:text-[#18181B] cursor-pointer"
                aria-label="关闭侧栏"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 flex-1 overflow-y-auto space-y-5 text-xs">
              <dl className="grid grid-cols-2 gap-y-3.5 gap-x-4 pb-4 border-b border-[#F1F3F5]">
                <div>
                  <dt className="text-[#71717A]">状态</dt>
                  <dd className="mt-1 inline-flex items-center gap-1.5 font-medium text-[#18181B]">
                    <span
                      className="w-1.5 h-1.5 rounded-[1px]"
                      style={{ backgroundColor: STATUS_SWATCH_COLOR[inspectTask.status] }}
                    />
                    {TASK_STATUS_META[inspectTask.status].label}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#71717A]">当前版本</dt>
                  <dd className="mt-1 font-mono-tabular text-[#18181B]">
                    {inspectTask.current_version > 0 ? `v${inspectTask.current_version}` : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#71717A]">创建者 / 责任人</dt>
                  <dd className="mt-1 text-[#18181B]">
                    {inspectTask.owner.username} / {inspectTask.assignee ?? '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#71717A]">截止日期</dt>
                  <dd className="mt-1 font-mono-tabular text-[#18181B]">
                    {inspectTask.deadline ?? '—'}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-[#71717A]">影像与范围 (EPSG:4326)</dt>
                  <dd className="mt-1 font-mono-tabular text-[#18181B]">
                    {inspectTask.image_count} 景 · {formatBBoxCompact(inspectTask.bbox)}
                  </dd>
                </div>
              </dl>

              {inspectTask.description && (
                <div>
                  <div className="text-[#71717A] mb-1">测区说明</div>
                  <p className="text-[#3F3F46] leading-relaxed">{inspectTask.description}</p>
                </div>
              )}

              {inspectTask.last_review && (
                <div className="p-3 bg-[#FAFAFB] border border-[#E4E7EC] rounded">
                  <div className="font-medium text-[#18181B]">
                    最近审核记录（{inspectTask.last_review.by.username}）
                  </div>
                  <p className="text-[#52525B] mt-1 leading-relaxed">
                    {inspectTask.last_review.comment ?? '无附加意见'}
                  </p>
                  <div className="text-[11px] font-mono-tabular text-[#71717A] mt-1.5">
                    {formatDateTimeShort(inspectTask.last_review.at)}
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-[#E4E7EC] flex items-center justify-between gap-2 bg-[#FAFAFB]">
              <button
                type="button"
                onClick={() => setInspectTask(null)}
                className="h-8 px-3.5 text-xs text-[#3F3F46] bg-white border border-[#D0D5DD] rounded hover:bg-[#F7F8FA] cursor-pointer"
              >
                关闭
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate(`/tasks/${inspectTask.id}/upload`)}
                  className="h-8 px-3 text-xs font-medium text-[#1B4965] bg-white border border-[#1B4965]/35 hover:bg-[#1B4965]/5 rounded cursor-pointer"
                >
                  {t('action_pipeline')}
                </button>
                {canViewTaskPolygons(inspectTask) && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        !canEditTaskPolygons(inspectTask, user) && canReviewTask(inspectTask, user)
                          ? `/reviews/${inspectTask.id}`
                          : `/tasks/${inspectTask.id}/edit`,
                      )
                    }
                    className="h-8 px-4 text-xs font-medium text-white bg-[#1B4965] hover:bg-[#153A50] rounded cursor-pointer"
                  >
                    {canEditTaskPolygons(inspectTask, user)
                      ? t('action_edit_map')
                      : canReviewTask(inspectTask, user)
                        ? t('action_review_map')
                        : t('action_view_map')}
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[1200] bg-zinc-950/35 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white border border-[#E4E7EC] rounded-md shadow-xl w-full max-w-[400px] p-5">
            <h3 className="text-[15px] font-semibold text-[#18181B]">确认删除调查任务</h3>
            <p className="text-xs text-[#52525B] mt-2 leading-relaxed">
              将同步移除“<strong className="text-[#18181B]">{deleteTarget.name}</strong>
              ”下的影像、多边形与版本历史，删除后无法恢复。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-8 px-3.5 text-xs text-[#3F3F46] bg-white border border-[#D0D5DD] rounded hover:bg-[#F7F8FA] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.id)}
                className="h-8 px-3.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded cursor-pointer"
              >
                {deleteMutation.isPending ? '正在删除...' : '删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
