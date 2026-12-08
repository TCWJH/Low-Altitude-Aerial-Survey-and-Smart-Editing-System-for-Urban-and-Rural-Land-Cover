import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import { tasksApi } from '../api/endpoints';
import { TASK_STATUS_META } from '../constants/landCover';
import { ApiError } from '../types/api';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import { Button } from '../components/ui/Button';
import { DataTable } from '../components/ui/DataTable';
import { EmptyState } from '../components/ui/EmptyState';
import { PageHeader } from '../components/ui/PageHeader';
import { Toolbar } from '../components/ui/Toolbar';

const RETENTION_DAYS = 30;
const PAGE_SIZE = 20;

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

function daysLeft(deletedAt: string): number {
  const deleted = new Date(deletedAt).getTime();
  const deadline = deleted + RETENTION_DAYS * 24 * 3600 * 1000;
  return Math.max(0, Math.ceil((deadline - Date.now()) / (24 * 3600 * 1000)));
}

/**
 * 回收站。
 *
 * 为什么需要这一页：后端在加固里把"删除任务"改成了软删除——任务立刻从任务列表消失，
 * 但多边形/版本/审核记录都还在库里，30 天内可恢复，之后由后端定时物理清理。
 * 没有这一页，用户删错任务就只能去数据库里捞，等于把"可恢复"做成了"看不见"。
 *
 * 与"归档"的区别：归档用于已审核通过（done）的成果下架，不删数据、不占回收站名额，
 * 也不受 30 天限制。
 */
export function RecycleBinPage() {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const pushToast = useToastStore((s) => s.push);
  const [page, setPage] = useState(1);

  const trash = useQuery({
    queryKey: ['trash', page],
    queryFn: () => tasksApi.trash(page, PAGE_SIZE),
  });

  const restore = useMutation({
    mutationFn: (taskId: string) => tasksApi.restore(taskId),
    onSuccess: (task) => {
      pushToast('success', `已恢复任务「${task.name}」`);
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (error: unknown) => {
      pushToast('error', error instanceof ApiError ? error.message : '恢复失败');
    },
  });

  const items = trash.data?.items ?? [];
  const total = trash.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="mx-auto max-w-[1680px] px-5 py-5 lg:px-8">
      <PageHeader
        icon={<Trash2 className="h-5 w-5" />}
        title="回收站"
        count={total > 0 ? `${total} 项` : undefined}
        description={
          <>
            删除的任务会在这里保留 {RETENTION_DAYS} 天，期间可随时恢复；到期后后端会自动清理影像与图斑记录。
            {user?.role === 'admin' ? ' 你是管理员，可以看到所有人删除的任务。' : ' 你只能看到自己删除的任务。'}
          </>
        }
        actions={
          <Button variant="secondary" size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => void trash.refetch()}>
            刷新
          </Button>
        }
      />

      <Toolbar
        className="mt-4"
        left={
          <p className="flex items-center gap-1.5 text-xs text-ink-3">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-warning" />
            已审核通过（done）的任务不允许删除，只能归档——为了保护交付成果不被一次性抹掉。
          </p>
        }
      />

      <div className="mt-3">
        <DataTable
          rows={items}
          rowKey={({ task }) => task.id}
          loading={trash.isLoading}
          error={trash.isError ? (trash.error instanceof ApiError ? trash.error.message : '回收站加载失败') : null}
          onRetry={() => void trash.refetch()}
          empty={
            <EmptyState
              icon={<ArchiveRestore className="h-6 w-6" />}
              title="回收站是空的"
              description={`被删除的任务会在这里保留 ${RETENTION_DAYS} 天，删除后如果想反悔，回来这里点「恢复」即可。`}
            />
          }
          footer={
            totalPages > 1 ? (
              <div className="flex items-center justify-between px-3.5 py-2 text-xs text-ink-3">
                <span>
                  共 {total} 条 · 第 {page}/{totalPages} 页
                </span>
                <div className="flex gap-2">
                  <Button variant="secondary" size="xs" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                    上一页
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            ) : null
          }
          columns={[
            {
              key: 'task',
              header: '任务',
              render: ({ task }) => (
                <div className="min-w-0">
                  <div className="truncate font-medium text-ink" title={task.name}>
                    {task.name}
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-[11px] text-ink-3">{task.id.slice(0, 8)}…</div>
                </div>
              ),
            },
            {
              key: 'status',
              header: '状态',
              width: '120px',
              render: ({ task }) => {
                const status = TASK_STATUS_META[task.status];
                return (
                  <span className={`whitespace-nowrap rounded-full border border-line bg-inset px-2 py-0.5 text-xs ${status?.textClass ?? 'text-ink-2'}`}>
                    {status?.label ?? task.status}
                  </span>
                );
              },
            },
            {
              key: 'deleted_at',
              header: '删除时间',
              width: '170px',
              render: ({ deleted_at: deletedAt }) => (
                <span className="whitespace-nowrap font-mono-tabular text-ink-2">{formatDateTime(deletedAt)}</span>
              ),
            },
            {
              key: 'days_left',
              header: '剩余可恢复',
              width: '110px',
              render: ({ deleted_at: deletedAt }) => {
                const left = daysLeft(deletedAt);
                return (
                  <span className={left <= 3 ? 'font-medium text-danger' : 'font-mono-tabular text-ink-2'}>
                    {left} 天
                  </span>
                );
              },
            },
            {
              key: 'reason',
              header: '删除原因',
              render: ({ delete_reason: reason }) => (
                <span className="block max-w-[16rem] truncate text-ink-3" title={reason ?? ''}>
                  {reason || '—'}
                </span>
              ),
            },
            {
              key: 'actions',
              header: '操作',
              width: '96px',
              align: 'right',
              render: ({ task }) => (
                <Button
                  variant="success"
                  size="xs"
                  loading={restore.isPending && restore.variables === task.id}
                  onClick={() => restore.mutate(task.id)}
                >
                  恢复
                </Button>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}
