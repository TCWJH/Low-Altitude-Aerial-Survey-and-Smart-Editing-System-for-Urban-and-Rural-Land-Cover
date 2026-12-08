import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import { tasksApi } from '../api/endpoints';
import { TASK_STATUS_META } from '../constants/landCover';
import { ApiError } from '../types/api';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';

const RETENTION_DAYS = 30;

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
    queryFn: () => tasksApi.trash(page, 20),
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
  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <header className="mb-4 flex items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-800">
            <Trash2 className="h-5 w-5 text-slate-500" />
            回收站
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            删除的任务会在这里保留 {RETENTION_DAYS} 天，期间可随时恢复；到期后后端会自动清理影像与图斑记录。
            {user?.role === 'admin' ? ' 你是管理员，可以看到所有人删除的任务。' : ' 你只能看到自己删除的任务。'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void trash.refetch()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
        >
          <RotateCcw className="h-4 w-4" />
          刷新
        </button>
      </header>

      {trash.isLoading ? (
        <p className="py-16 text-center text-sm text-slate-500">加载中…</p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 py-16 text-center">
          <ArchiveRestore className="mx-auto mb-2 h-8 w-8 text-slate-300" />
          <p className="text-sm text-slate-500">回收站是空的</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">任务</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 font-medium">删除时间</th>
                <th className="px-4 py-2.5 font-medium">剩余可恢复</th>
                <th className="px-4 py-2.5 font-medium">删除原因</th>
                <th className="px-4 py-2.5 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ task, deleted_at: deletedAt, delete_reason: reason }) => {
                const status = TASK_STATUS_META[task.status];
                return (
                  <tr key={task.id} className="border-t border-slate-100">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-800">{task.name}</div>
                      <div className="text-xs text-slate-400">{task.id.slice(0, 8)}…</div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full bg-slate-100 px-2 py-0.5 text-xs ${status?.textClass ?? 'text-slate-600'}`}
                      >
                        {status?.label ?? task.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{formatDateTime(deletedAt)}</td>
                    <td className="px-4 py-3">
                      <span className={daysLeft(deletedAt) <= 3 ? 'font-medium text-rose-600' : 'text-slate-600'}>
                        {daysLeft(deletedAt)} 天
                      </span>
                    </td>
                    <td className="max-w-[16rem] truncate px-4 py-3 text-slate-500" title={reason ?? ''}>
                      {reason || '—'}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={restore.isPending}
                        onClick={() => restore.mutate(task.id)}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        恢复
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-500">
          <span>
            共 {total} 条 · 第 {page}/{totalPages} 页
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-200 px-3 py-1 disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-slate-200 px-3 py-1 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      )}

      <p className="mt-6 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        已审核通过（done）的任务不允许删除，只能归档——这是为了保护交付成果不被一次性抹掉。
      </p>
    </div>
  );
}
