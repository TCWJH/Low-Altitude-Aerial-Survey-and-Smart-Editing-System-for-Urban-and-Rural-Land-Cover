import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ScrollText, Search, ShieldAlert } from 'lucide-react';
import { auditApi } from '../api/endpoints';
import { ApiError } from '../types/api';
import { useAuthStore } from '../stores/authStore';
import { Button } from '../components/ui/Button';
import { DataTable } from '../components/ui/DataTable';
import { EmptyState } from '../components/ui/EmptyState';
import { PageHeader } from '../components/ui/PageHeader';
import { SearchInput, Toolbar } from '../components/ui/Toolbar';

const PAGE_SIZE = 30;

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 19).replace('T', ' ');
}

function statusTone(status: number | null): string {
  if (status === null) return 'text-ink-3';
  if (status >= 500) return 'text-danger';
  if (status >= 400) return 'text-warning';
  return 'text-success';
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
        page_size: PAGE_SIZE,
        action: applied.action,
        actor: applied.actor,
      }),
    enabled: user?.role === 'admin',
  });

  if (user?.role !== 'admin') {
    return (
      <main className="mx-auto w-full max-w-[1680px] px-5 py-5 lg:px-8">
        <EmptyState
          icon={<ShieldAlert className="h-6 w-6" />}
          title="审计日志仅管理员可见"
        />
      </main>
    );
  }

  const items = logs.data?.items ?? [];
  const total = logs.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(applied.action || applied.actor);

  return (
    <main className="mx-auto w-full max-w-[1680px] px-5 py-5 lg:px-8">
      <PageHeader
        icon={<ScrollText className="h-5 w-5" />}
        title="审计日志"
        count={`${total} 条`}
        description={
          <>
            记录所有写操作与失败请求。按动作前缀（如 <code className="rounded bg-inset px-1 font-mono">tasks.</code>）或账号过滤。
          </>
        }
      />

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setApplied({ action: action.trim() || undefined, actor: actor.trim() || undefined });
        }}
      >
        <Toolbar
          left={
            <>
              <SearchInput
                value={action}
                onChange={setAction}
                placeholder="动作前缀，如 tasks.create / polygons."
                aria-label="动作前缀"
                className="w-full sm:w-64"
              />
              <SearchInput
                value={actor}
                onChange={setActor}
                placeholder="账号，如 surveyor1"
                aria-label="账号"
                className="w-full sm:w-48"
              />
            </>
          }
          right={
            <>
              {hasFilters ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAction('');
                    setActor('');
                    setApplied({});
                    setPage(1);
                  }}
                >
                  清除过滤
                </Button>
              ) : null}
              <Button type="submit" variant="primary" size="sm" icon={<Search className="h-3.5 w-3.5" />}>
                应用筛选
              </Button>
            </>
          }
        />
      </form>

      <div className="mt-3">
        <DataTable
          rows={items}
          rowKey={(log) => String(log.id)}
          loading={logs.isLoading}
          error={logs.isError ? (logs.error instanceof ApiError ? logs.error.message : '审计日志加载失败') : null}
          onRetry={() => void logs.refetch()}
          empty={
            <EmptyState
              title="没有匹配的审计记录"
              description="调整动作前缀或账号后重新应用筛选。"
            />
          }
          footer={
            totalPages > 1 ? (
              <div className="flex items-center justify-between px-3.5 py-2 text-xs text-ink-3">
                <span>
                  共 {total} 条 · 第 {page}/{totalPages} 页
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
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
              key: 'at',
              header: '时间',
              width: '170px',
              render: (log) => (
                <span className="whitespace-nowrap font-mono-tabular text-ink-2">{formatDateTime(log.at)}</span>
              ),
            },
            {
              key: 'actor',
              header: '账号',
              width: '130px',
              render: (log) => <span className="text-ink-2">{log.actor_username ?? '—'}</span>,
            },
            {
              key: 'action',
              header: '动作',
              render: (log) => <span className="font-mono text-xs text-ink-2">{log.action}</span>,
            },
            {
              key: 'target',
              header: '对象',
              width: '150px',
              render: (log) => (
                <div className="text-xs text-ink-3">
                  {log.target_type ?? '—'}
                  {log.target_id ? <div className="font-mono text-[11px]">{log.target_id.slice(0, 8)}…</div> : null}
                </div>
              ),
            },
            {
              key: 'status',
              header: '结果',
              width: '80px',
              render: (log) => (
                <span className={`font-mono text-xs ${statusTone(log.status)}`}>{log.status ?? '—'}</span>
              ),
            },
            {
              key: 'ip',
              header: '来源 IP',
              width: '130px',
              render: (log) => <span className="text-xs text-ink-3">{log.ip ?? '—'}</span>,
            },
            {
              key: 'detail',
              header: '明细',
              className: 'max-w-[22rem]',
              render: (log) => (
                <span
                  className="block truncate font-mono text-[11px] text-ink-3"
                  title={log.detail ? JSON.stringify(log.detail) : ''}
                >
                  {log.detail ? JSON.stringify(log.detail) : '—'}
                </span>
              ),
            },
            {
              key: 'request_id',
              header: '请求 ID',
              width: '140px',
              render: (log) =>
                log.request_id ? (
                  <span className="font-mono text-[11px] text-ink-3" title={log.request_id}>
                    {log.request_id.slice(0, 8)}…
                  </span>
                ) : (
                  <span className="text-[11px] text-ink-3">—</span>
                ),
            },
          ]}
        />
      </div>
    </main>
  );
}
