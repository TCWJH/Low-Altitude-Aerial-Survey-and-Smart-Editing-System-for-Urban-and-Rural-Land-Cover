import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  GripVertical,
  Inbox,
  LayoutGrid,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { tasksApi } from '../api/endpoints';
import { TASK_STATUS_META } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import type { Task, TaskStatus } from '../types/api';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { PageHeader } from '../components/ui/PageHeader';
import { CardSkeleton } from '../components/ui/Skeleton';
import { InputDialog } from '../components/ui/InputDialog';
import { Toolbar } from '../components/ui/Toolbar';

const COLUMNS: { status: TaskStatus; hint: string }[] = [
  { status: 'pending', hint: '已建单，等待上传影像' },
  { status: 'uploading', hint: '影像在上传/解析中' },
  { status: 'inferring', hint: '排队或推理中，由系统推进' },
  { status: 'reviewing', hint: '已提交，等审核员判定' },
  { status: 'done', hint: '已审核通过、可交付' },
];

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : '—';

/**
 * 任务看板：把"现在手里有哪些事、卡在哪一步"一屏看完。
 *
 * <p>列不是我随意分的，是状态机里的五个稳定态（pending/uploading/inferring/reviewing/done）。
 * 拖动只在状态机允许的迁移上生效：拖到"待审核"= 提交审核，拖到"已完成"= 审核通过，
 * 拖回"草稿"= 退回重做；其余方向（上传中/推理中）由系统驱动，拖动会被弹回并提示原因——
 * 宁可弹回，也不要让用户以为手动能改一个后台正在跑的推理。</p>
 */
export function BoardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const isReviewer = user?.role === 'admin' || user?.role === 'reviewer';
  const [dragId, setDragId] = useState<string | null>(null);
  const [hover, setHover] = useState<TaskStatus | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Task | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['tasks', 'board'],
    queryFn: () => tasksApi.list({ page: 1, page_size: 200, sort: 'created_at_desc' }),
  });
  const tasks = tasksQuery.data?.items ?? [];

  const grouped = useMemo(() => {
    const map = new Map<TaskStatus, Task[]>();
    for (const column of COLUMNS) map.set(column.status, []);
    for (const task of tasks) {
      // failed 不占列，统一放进"需要处理"提示区，避免看板上出现一个永远空的红列
      if (task.status === 'failed') continue;
      map.get(task.status)?.push(task);
    }
    return map;
  }, [tasks]);
  const failed = tasks.filter((task) => task.status === 'failed');

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    void queryClient.invalidateQueries({ queryKey: ['task'] });
  };

  const run = useMutation({
    mutationFn: async (input: { task: Task; to: TaskStatus; reason?: string }) => {
      if (input.to === 'reviewing') {
        return tasksApi.submit(input.task.id, '看板提交审核');
      }
      if (input.to === 'done') {
        return tasksApi.review(input.task.id, { action: 'approve', comment: '看板审核通过' });
      }
      if (input.to === 'pending') {
        return tasksApi.review(input.task.id, {
          action: 'reject',
          comment: input.reason ?? '请补充低置信度图斑的复核',
        });
      }
      return null;
    },
    onSuccess: (result, input) => {
      if (result === null) {
        setNotice({ tone: 'warn', text: '已取消，未做任何改动' });
        return;
      }
      setNotice({ tone: 'ok', text: `「${input.task.name}」已进入${TASK_STATUS_META[input.to].label}` });
      invalidate();
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : '操作失败';
      setNotice({ tone: 'warn', text: message });
    },
  });

  function drop(to: TaskStatus) {
    setHover(null);
    const task = tasks.find((row) => row.id === dragId);
    setDragId(null);
    if (!task || task.status === to) return;

    const allowed =
      (to === 'reviewing' && ['pending', 'uploading', 'failed'].includes(task.status)) ||
      (to === 'done' && task.status === 'reviewing') ||
      (to === 'pending' && task.status === 'reviewing');
    if (!allowed) {
      setNotice({
        tone: 'warn',
        text:
          to === 'inferring' || to === 'uploading'
            ? '上传与推理由系统推进，不能手动拖动；请先上传影像或启动推理。'
            : `「${TASK_STATUS_META[task.status].label}」不能直接拖到「${TASK_STATUS_META[to].label}」`,
      });
      return;
    }
    if ((to === 'done' || to === 'pending') && !isReviewer) {
      setNotice({ tone: 'warn', text: '只有审核员或管理员可以审核任务' });
      return;
    }
    // 退回要写原因：用对话框收集，不再用 window.prompt（原生弹窗会遮住页面且不可主题化）。
    if (to === 'pending') {
      setRejectTarget(task);
      return;
    }
    run.mutate({ task, to });
  }

  const confirmReject = (reason: string) => {
    if (!rejectTarget) return;
    run.mutate(
      { task: rejectTarget, to: 'pending', reason },
      { onSettled: () => setRejectTarget(null) },
    );
  };

  return (
    <main className="mx-auto w-full max-w-[1680px] px-5 py-5 lg:px-8">
      <PageHeader
        icon={<LayoutGrid className="h-4 w-4" aria-hidden />}
        title="任务看板"
        count={`${tasks.length} 个任务`}
        description="按状态分列看进度。拖到相邻列执行合法动作：待审核 = 提交、已完成 = 通过、草稿 = 退回。"
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
            loading={tasksQuery.isFetching}
            onClick={() => void tasksQuery.refetch()}
          >
            刷新
          </Button>
        }
      />

      <Toolbar
        right={
          <div className="text-xs text-ink-3">
            共 {tasks.length} 个任务 · 待审核{' '}
            <span className="font-mono-tabular font-semibold text-ink">
              {grouped.get('reviewing')?.length ?? 0}
            </span>{' '}
            个
          </div>
        }
      />

      {notice && (
        <div
          role="status"
          className={`mt-3 rounded-lg border px-3.5 py-2 text-xs ${
            notice.tone === 'ok'
              ? 'border-success/30 bg-success-soft text-success'
              : 'border-warning/30 bg-warning-soft text-warning'
          }`}
        >
          {notice.text}
        </div>
      )}

      {failed.length > 0 && (
        <div className="mt-3 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2 text-xs text-danger">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
            {failed.length} 个任务处于失败态
          </span>
          ：{failed.map((task) => task.name).join('、')}。打开任务可查看推理日志后重新提交。
        </div>
      )}

      {tasksQuery.isLoading ? (
        <div className="mt-4 rounded-xl border border-line bg-surface p-4">
          <CardSkeleton lines={3} />
        </div>
      ) : tasks.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            icon={<Inbox className="h-6 w-6" />}
            title="还没有任务"
            description="先在任务列表里新建一个调查任务，看板会自动出现。"
          />
        </div>
      ) : (
        <div className="mt-4 grid gap-3 lg:grid-cols-5">
          {COLUMNS.map((column) => {
            const meta = TASK_STATUS_META[column.status];
            const rows = grouped.get(column.status) ?? [];
            const active = hover === column.status;
            return (
              <section
                key={column.status}
                onDragOver={(event) => {
                  event.preventDefault();
                  setHover(column.status);
                }}
                onDragLeave={() => setHover((current) => (current === column.status ? null : current))}
                onDrop={(event) => {
                  event.preventDefault();
                  drop(column.status);
                }}
                className={`flex min-h-[420px] flex-col rounded-xl border bg-subtle/40 p-2 ${
                  active ? 'border-accent ring-1 ring-accent' : 'border-line'
                }`}
              >
                <header className="flex items-start justify-between gap-2 px-1 pb-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] uppercase leading-4 tracking-wide text-ink-3">
                      <span className={meta.textClass} aria-hidden>{meta.glyph}</span>
                      {meta.label}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] leading-4 text-ink-3" title={column.hint}>
                      {column.hint}
                    </p>
                  </div>
                  <span className="rounded-full border border-line bg-surface px-1.5 font-mono-tabular text-[10px] leading-4 text-ink-3">
                    {rows.length}
                  </span>
                </header>

                <div className="flex-1 space-y-2">
                  {rows.map((task) => (
                    <article
                      key={task.id}
                      draggable
                      onDragStart={(event) => {
                        setDragId(task.id);
                        event.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setHover(null);
                      }}
                      onClick={() => navigate(`/tasks/${task.id}`)}
                      className={`cursor-grab rounded-lg border border-line bg-surface p-2.5 shadow-sm transition active:cursor-grabbing hover:border-line-strong ${
                        dragId === task.id ? 'opacity-50' : ''
                      }`}
                    >
                      <div className="flex items-start gap-1.5">
                        <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
                        <h3 className="min-w-0 flex-1 break-words text-[12.5px] font-semibold leading-snug text-ink">
                          {task.name}
                        </h3>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-ink-3">
                        <span className="font-mono-tabular">v{task.current_version}</span>
                        <span>{task.image_count} 张影像</span>
                        {task.assignee && <span className="truncate">负责 {task.assignee}</span>}
                        <span>更新 {fmtDate(task.updated_at)}</span>
                      </div>
                      {task.status === 'inferring' && (
                        <div className="mt-1.5 flex items-center gap-1 text-[11px] leading-4 text-accent-ink">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
                          推理进行中（进度见任务页）
                        </div>
                      )}
                      {task.status === 'reviewing' && (
                        <Button
                          variant="secondary"
                          size="xs"
                          className="mt-2"
                          icon={<ShieldCheck className="h-3 w-3" aria-hidden />}
                          onClick={(event) => {
                            event.stopPropagation();
                            navigate(`/reviews/${task.id}`);
                          }}
                        >
                          去审核
                          <ArrowRight className="h-3 w-3" aria-hidden />
                        </Button>
                      )}
                    </article>
                  ))}
                  {rows.length === 0 && (
                    <p className="px-1 py-6 text-center text-[11px] text-ink-3">暂无任务</p>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <p className="mt-4 text-[11px] leading-4 text-ink-3">
        提示：审核通过后任务进入"已完成"，成果按版本冻结；退回会把任务打回"草稿"并记录原因，审查链在任务页的"版本记录"里可查。
      </p>

      <InputDialog
        open={rejectTarget !== null}
        title="退回任务"
        description={
          rejectTarget
            ? `把「${rejectTarget.name}」退回草稿。原因会写进审核记录，调查员会在通知里看到。`
            : undefined
        }
        label="退回原因"
        placeholder="请补充低置信度图斑的复核"
        initialValue="请补充低置信度图斑的复核"
        required
        requiredMessage="退回必须写原因，调查员才知道要改什么"
        maxLength={200}
        confirmText="确认退回"
        variant="danger"
        submitting={run.isPending}
        onClose={() => setRejectTarget(null)}
        onSubmit={confirmReject}
      />
    </main>
  );
}
