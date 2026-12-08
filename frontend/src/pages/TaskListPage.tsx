import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  AlertCircle,
  Inbox,
  LayoutGrid,
  List,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { tasksApi, usersApi } from '../api/endpoints';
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
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { InputDialog } from '../components/ui/InputDialog';
import { TableSkeleton } from '../components/ui/Skeleton';
import { CreateTaskModal } from '../components/CreateTaskModal';

/** 批量条「责任人」下拉里代表「取消指派」(assignee=null) 的哨兵值。 */
const UNASSIGN_OPTION = '__unassign__';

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
  // 批量操作：选中集合 + 执行中标记 + 危险操作（删除）的结果弹窗
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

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

  // 批量指派责任人下拉的数据源（与新建任务弹窗共用同一缓存键）
  const pickableQuery = useQuery({
    queryKey: ['users-pickable'],
    queryFn: () => usersApi.pickable(),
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

  /* ------------------------------ 批量选择与批量操作 ------------------------------ */

  // 过滤/排序条件一变，之前选中的任务可能已不可见：清空选择，避免“对着空气操作”。
  useEffect(() => {
    setSelectedIds(new Set());
  }, [queryParams]);

  const visibleIds = useMemo(() => tasks.map((task) => task.id), [tasks]);
  const selectedTasks = useMemo(
    () => tasks.filter((task) => selectedIds.has(task.id)),
    [tasks, selectedIds],
  );
  const selectedVisibleCount = visibleIds.filter((id) => selectedIds.has(id)).length;
  const deletableSelectedCount = selectedTasks.filter((task) => canDeleteTask(task, user)).length;
  const skippedSelectedCount = selectedTasks.length - deletableSelectedCount;
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;
  const someVisibleSelected = selectedVisibleCount > 0;

  // 表头复选框的「部分选中」只有命令式设置 indeterminate 才能表达。
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected && !allVisibleSelected;
    }
  }, [someVisibleSelected, allVisibleSelected]);

  const toggleTaskSelected = (taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      visibleIds.forEach((id) => {
        if (allVisibleSelected) next.delete(id);
        else next.add(id);
      });
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  /**
   * 串行执行逐条请求后交给 Promise.allSettled：既不会一次把后端打爆，
   * 又能拿到每条任务的 fulfilled/rejected，便于统计成功与失败名单。
   */
  const runSequential = async (
    targets: Task[],
    run: (task: Task) => Promise<unknown>,
  ): Promise<{ succeeded: Task[]; failed: Array<{ task: Task; message: string }> }> => {
    const chain: Array<Promise<unknown>> = [];
    targets.forEach((target) => {
      const previous = chain.length > 0 ? chain[chain.length - 1] : Promise.resolve();
      chain.push(
        previous.catch(() => undefined).then(() => run(target)),
      );
    });
    const settled = await Promise.allSettled(chain);
    const succeeded: Task[] = [];
    const failed: Array<{ task: Task; message: string }> = [];
    settled.forEach((result, index) => {
      const task = targets[index];
      if (!task) return;
      if (result.status === 'fulfilled') {
        succeeded.push(task);
      } else {
        failed.push({
          task,
          message: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    });
    return { succeeded, failed };
  };

  const formatNameList = (names: string[]) => {
    const head = names.slice(0, 5).join('、');
    return names.length > 5 ? `${head} 等 ${names.length} 个` : head;
  };

  /** 统一收尾：汇报成功/失败/跳过，刷新列表并清空选择。 */
  const finishBulk = async (
    verb: string,
    succeeded: Task[],
    failed: Array<{ task: Task; message: string }>,
    skipped: string[] = [],
  ) => {
    const notes: string[] = [];
    if (failed.length > 0) {
      notes.push(`失败 ${failed.length} 个：${formatNameList(failed.map((item) => item.task.name))}`);
    }
    if (skipped.length > 0) {
      notes.push(`跳过 ${skipped.length} 个（不满足删除条件）：${formatNameList(skipped)}`);
    }
    const hasProblem = notes.length > 0;
    pushToast(
      hasProblem ? 'warning' : 'success',
      `已${verb} ${succeeded.length} 个任务`,
      hasProblem
        ? notes.join('；')
        : succeeded.length > 0
          ? formatNameList(succeeded.map((task) => task.name))
          : '没有任务被修改',
    );
    setBulkDeleteOpen(false);
    clearSelection();
    await queryClient.invalidateQueries({ queryKey: ['tasks'] });
  };

  const handleBulkArchive = async () => {
    if (bulkBusy || selectedTasks.length === 0) return;
    setBulkBusy(true);
    try {
      const { succeeded, failed } = await runSequential(selectedTasks, (task) =>
        tasksApi.archive(task.id),
      );
      await finishBulk('归档', succeeded, failed);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkUnarchive = async () => {
    if (bulkBusy || selectedTasks.length === 0) return;
    setBulkBusy(true);
    try {
      const { succeeded, failed } = await runSequential(selectedTasks, (task) =>
        tasksApi.unarchive(task.id),
      );
      await finishBulk('恢复', succeeded, failed);
    } finally {
      setBulkBusy(false);
    }
  };

  /** 只有 canDeleteTask 为真的任务才真正删除，其余跳过并在 toast 里点名。 */
  const handleBulkDelete = async (reason: string) => {
    if (bulkBusy) return;
    const deletable = selectedTasks.filter((task) => canDeleteTask(task, user));
    const skipped = selectedTasks
      .filter((task) => !canDeleteTask(task, user))
      .map((task) => task.name);
    if (deletable.length === 0) {
      setBulkDeleteOpen(false);
      clearSelection();
      pushToast('warning', '没有可删除的任务', '所选任务均不满足删除条件，已全部跳过');
      return;
    }
    setBulkBusy(true);
    try {
      const { succeeded, failed } = await runSequential(deletable, (task) =>
        tasksApi.remove(task.id, reason || null),
      );
      // 被删掉的正是当前抽屉里的任务时，顺手关掉抽屉，避免展示已删除数据。
      if (inspectTask && succeeded.some((task) => task.id === inspectTask.id)) {
        setInspectTask(null);
      }
      await finishBulk('删除', succeeded, failed, skipped);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkAssign = async (value: string) => {
    if (bulkBusy || selectedTasks.length === 0) return;
    const assignee = value === UNASSIGN_OPTION ? null : value;
    setBulkBusy(true);
    try {
      const { succeeded, failed } = await runSequential(selectedTasks, (task) =>
        tasksApi.update(task.id, { assignee }),
      );
      await finishBulk(assignee === null ? '取消指派' : '指派', succeeded, failed);
    } finally {
      setBulkBusy(false);
    }
  };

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

      {/* 批量操作条：有选中项才出现；sticky 吸顶保证滚动长列表时仍可操作 */}
      {selectedIds.size > 0 && (
        <div className="sticky top-12 z-30 mt-3.5 flex flex-wrap items-center gap-2 rounded-[var(--gis-radius-md)] border border-[var(--gis-border)] bg-[var(--gis-surface)] px-3 py-2 shadow-[var(--gis-shadow-sm)]">
          <span className="text-xs font-medium text-[var(--gis-ink)]">
            已选 <span className="font-mono-tabular">{selectedIds.size}</span> 个
          </span>
          <span className="h-4 w-px bg-[var(--gis-border)]" aria-hidden="true" />
          <Button
            size="xs"
            variant="secondary"
            icon={<Archive className="h-3.5 w-3.5" aria-hidden />}
            disabled={bulkBusy}
            onClick={handleBulkArchive}
          >
            归档
          </Button>
          <Button
            size="xs"
            variant="secondary"
            icon={<ArchiveRestore className="h-3.5 w-3.5" aria-hidden />}
            disabled={bulkBusy}
            onClick={handleBulkUnarchive}
          >
            恢复
          </Button>
          <Button
            size="xs"
            variant="danger"
            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
            disabled={bulkBusy || deletableSelectedCount === 0}
            title={
              deletableSelectedCount === 0 ? '所选任务均不满足删除条件' : '批量删除所选任务'
            }
            onClick={() => setBulkDeleteOpen(true)}
          >
            删除
          </Button>

          <select
            aria-label="批量指派责任人"
            value=""
            disabled={bulkBusy}
            onChange={(event) => {
              const value = event.target.value;
              if (!value) return;
              void handleBulkAssign(value);
            }}
            className="h-7 cursor-pointer rounded-[var(--gis-radius-sm)] border border-[var(--gis-border-strong)] bg-[var(--gis-surface)] px-2 text-[11px] text-[var(--gis-ink)] focus:border-[var(--gis-accent)] focus:outline-none disabled:pointer-events-none disabled:opacity-50"
          >
            <option value="" disabled>
              指派责任人…
            </option>
            {(pickableQuery.data ?? []).map((member) => (
              <option key={member.id} value={member.username}>
                {member.username}
              </option>
            ))}
            <option value={UNASSIGN_OPTION}>取消指派</option>
          </select>

          {bulkBusy && (
            <span className="text-[11px] text-[var(--gis-ink-muted)]">处理中…</span>
          )}

          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            disabled={bulkBusy}
            onClick={clearSelection}
          >
            清除
          </Button>
        </div>
      )}

      {/* Main Content */}
      <div className="mt-3.5">
        {tasksQuery.isLoading ? (
          <div className="bg-white border rounded p-3">
            <TableSkeleton rows={5} columns={5} />
          </div>
        ) : tasksQuery.isError ? (
          <EmptyState
            icon={<AlertCircle className="h-5 w-5" />}
            title="任务列表加载失败"
            description={(tasksQuery.error as Error)?.message ?? '请稍后重试'}
            action={
              <Button variant="secondary" onClick={() => tasksQuery.refetch()}>
                重新加载
              </Button>
            }
          />
        ) : tasks.length === 0 ? (
          <EmptyState
            icon={<Inbox className="h-5 w-5" />}
            title="暂无匹配的调查任务"
            description="可调整筛选条件或新建调查任务。"
            action={
              <div className="flex items-center justify-center gap-2">
                {(selectedStatus !== 'all' || keyword || onlyMine || onlyAssigned) && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSelectedStatus('all');
                      setKeyword('');
                      setOnlyMine(false);
                      setOnlyAssigned(false);
                    }}
                  >
                    清除筛选
                  </Button>
                )}
                <Button variant="primary" onClick={() => setCreateOpen(true)}>
                  新建任务
                </Button>
              </div>
            }
          />
        ) : viewMode === 'table' ? (
          <div className="bg-white border border-[#E4E7EC] rounded overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#FAFAFB] border-b border-[#E4E7EC] text-[11.5px] font-medium text-[#52525B]">
                    <th className="w-9 py-2.5 pl-4 pr-1">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        aria-label="全选当前列表任务"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        className="h-3.5 w-3.5 cursor-pointer rounded-[var(--gis-radius-sm)] border-[var(--gis-border-strong)] accent-[var(--gis-accent)]"
                      />
                    </th>
                    <th className="py-2.5 pl-2 pr-3 w-[36%]">{t('col_task')}</th>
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
                    const selected = selectedIds.has(task.id);

                    return (
                      <tr
                        key={task.id}
                        className={`transition-colors align-top ${
                          selected ? 'bg-[var(--gis-surface-subtle)]' : 'hover:bg-[var(--gis-surface-subtle)]'
                        }`}
                      >
                        <td className="py-3 pl-4 pr-1" onClick={(event) => event.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`选择任务 ${task.name}`}
                            checked={selected}
                            onChange={() => toggleTaskSelected(task.id)}
                            onClick={(event) => event.stopPropagation()}
                            className="h-3.5 w-3.5 cursor-pointer rounded-[var(--gis-radius-sm)] border-[var(--gis-border-strong)] accent-[var(--gis-accent)]"
                          />
                        </td>
                        <td className="py-3 pl-2 pr-3">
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
              const selected = selectedIds.has(task.id);

              return (
                <article
                  key={task.id}
                  className={`flex flex-col justify-between gap-3 rounded border bg-[var(--gis-surface)] p-4 transition-colors ${
                    selected ? 'border-[var(--gis-accent)]' : 'border-[#E4E7EC] hover:border-[#C4CDD5]'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2">
                        <input
                          type="checkbox"
                          aria-label={`选择任务 ${task.name}`}
                          checked={selected}
                          onChange={() => toggleTaskSelected(task.id)}
                          onClick={(event) => event.stopPropagation()}
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer rounded-[var(--gis-radius-sm)] border-[var(--gis-border-strong)] accent-[var(--gis-accent)]"
                        />
                        <h3 className="text-[14px] font-semibold text-[var(--gis-ink)] leading-snug">
                          {task.name}
                        </h3>
                      </div>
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

      {/* 批量删除二次确认：收集原因（可留空）后才真正执行 */}
      <InputDialog
        open={bulkDeleteOpen}
        title={`确认删除 ${deletableSelectedCount} 个任务`}
        description={
          skippedSelectedCount > 0
            ? `所选 ${selectedTasks.length} 个任务中有 ${skippedSelectedCount} 个不满足删除条件（无权限或正在推理），将被跳过；其余任务进入回收站（30 天后清理），原因会写入删除审计。`
            : '删除后任务进入回收站（30 天后清理），原因会写入删除审计。'
        }
        label="删除原因（可留空，≤200 字）"
        placeholder="例如：重复建单 / 测区取消"
        confirmText="确认删除"
        variant="danger"
        submitting={bulkBusy}
        onClose={() => {
          if (bulkBusy) return;
          setBulkDeleteOpen(false);
        }}
        onSubmit={(reason) => {
          void handleBulkDelete(reason);
        }}
      />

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
