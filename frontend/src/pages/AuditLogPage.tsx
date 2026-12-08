import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History, Search } from 'lucide-react';
import { auditApi } from '../api/endpoints';
import { useAuthStore } from '../stores/authStore';

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

function statusTone(status: number | null): string {
  if (status === null) return 'text-slate-500';
  if (status >= 500) return 'text-rose-600';
  if (status >= 400) return 'text-amber-600';
  return 'text-emerald-600';
}

/**
 * 审计日志（仅管理员）。
 *
 * 后端 AuditInterceptor 对每个写请求（非 GET/HEAD/OPTIONS）和每个失败请求都记一条：
 * 谁、什么时候、从哪个 IP、对哪个 target 做了什么、结果码是多少、请求 id 是哪个。
 * 有了它，"这个图斑是谁改成农田的""为什么这个任务突然回退了"才能查，而不是互相猜。
 */
export function AuditLogPage() {
  const user = useAuthStore((s) => s.user);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [applied, setApplied] = useState<{ action?: string; actor?: string }>({});

  const logs = useQuery({
    queryKey: ['audit', page, applied],
    queryFn: () =>
      auditApi.list({
        page,
        page_size: 30,
        action: applied.action,
        actor: applied.actor,
      }),
    enabled: user?.role === 'admin',
  });

  if (user?.role !== 'admin') {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center text-sm text-slate-500">
        审计日志仅管理员可见。
      </div>
    );
  }

  const items = logs.data?.items ?? [];
  const total = logs.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 30));

  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <header className="mb-4">
        <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-800">
          <History className="h-5 w-5 text-slate-500" />
          审计日志
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          记录所有写操作与失败请求。按动作前缀（如 <code className="rounded bg-slate-100 px-1">tasks.</code>）或账号过滤。
        </p>
      </header>

      <form
        className="mb-4 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setApplied({ action: action.trim() || undefined, actor: actor.trim() || undefined });
        }}
      >
        <input
          value={action}
          onChange={(event) => setAction(event.target.value)}
          placeholder="动作前缀，如 tasks.create / polygons."
          className="w-64 rounded-lg border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-sky-400"
        />
        <input
          value={actor}
          onChange={(event) => setActor(event.target.value)}
          placeholder="账号，如 surveyor1"
          className="w-48 rounded-lg border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-sky-400"
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-900"
        >
          <Search className="h-4 w-4" />
          查询
        </button>
        {(applied.action || applied.actor) && (
          <button
            type="button"
            onClick={() => {
              setAction('');
              setActor('');
              setApplied({});
              setPage(1);
            }}
            className="text-sm text-slate-500 underline"
          >
            清除过滤
          </button>
        )}
        <span className="ml-auto text-xs text-slate-400">共 {total} 条</span>
      </form>

      {logs.isLoading ? (
        <p className="py-16 text-center text-sm text-slate-500">加载中…</p>
      ) : items.length === 0 ? (
        <p className="py-16 text-center text-sm text-slate-500">没有匹配的审计记录</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">时间</th>
                <th className="px-4 py-2.5 font-medium">账号</th>
                <th className="px-4 py-2.5 font-medium">动作</th>
                <th className="px-4 py-2.5 font-medium">对象</th>
                <th className="px-4 py-2.5 font-medium">结果</th>
                <th className="px-4 py-2.5 font-medium">IP</th>
                <th className="px-4 py-2.5 font-medium">明细</th>
              </tr>
            </thead>
            <tbody>
              {items.map((log) => (
                <tr key={log.id} className="border-t border-slate-100 align-top">
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{formatDateTime(log.at)}</td>
                  <td className="px-4 py-2.5 text-slate-700">{log.actor_username ?? '—'}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{log.action}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">
                    {log.target_type ?? '—'}
                    {log.target_id ? <div className="font-mono text-[11px]">{log.target_id.slice(0, 8)}…</div> : null}
                  </td>
                  <td className={`px-4 py-2.5 font-mono text-xs ${statusTone(log.status)}`}>{log.status ?? '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{log.ip ?? '—'}</td>
                  <td className="max-w-[22rem] px-4 py-2.5">
                    <span
                      className="block truncate font-mono text-[11px] text-slate-500"
                      title={log.detail ? JSON.stringify(log.detail) : ''}
                    >
                      {log.detail ? JSON.stringify(log.detail) : '—'}
                    </span>
                    {log.request_id ? (
                      <span className="text-[11px] text-slate-400">req {log.request_id.slice(0, 8)}…</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-500">
          <span>
            第 {page}/{totalPages} 页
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
    </div>
  );
}
