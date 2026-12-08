import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { ArrowUpRight, Inbox, Map as MapIcon } from 'lucide-react';
import { tasksApi } from '../api/endpoints';
import { TASK_STATUS_META } from '../constants/landCover';
import type { BBox, Task, TaskStatus } from '../types/api';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { PageHeader } from '../components/ui/PageHeader';
import { Toolbar, SearchInput, ToolbarSelect } from '../components/ui/Toolbar';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable';
import { EmptyState } from '../components/ui/EmptyState';
import { Button } from '../components/ui/Button';

const PAGE_SIZE = 20;

function formatBBoxCompact(bbox: BBox | null): string {
  if (!bbox) return '—';
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return `${minLng.toFixed(3)}°E–${maxLng.toFixed(3)}°E, ${minLat.toFixed(3)}°N–${maxLat.toFixed(3)}°N`;
}

function formatDateTimeShort(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

/**
 * 地图工作台的任务选择页。
 *
 * 它以前是一个 max-w-3xl 的裸 <ul>：没有页头、没有工具条、没有表头，
 * 一屏只放得下 6 条任务，和列表页完全不像同一套系统。这里改用页面骨架三件套，
 * 但保留原有语义：reviewer 打开审阅工作台、其他人打开编辑工作台，只有 1 个任务时直接跳转。
 */
export function MapTaskPickerPage() {
  const user = useAuthStore((state) => state.user);
  const { lang, t, statusLabel } = useI18n();
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<TaskStatus | 'all'>('all');
  const isEn = lang === 'en';
  const reviewer = user?.role === 'reviewer';
  const home = reviewer ? '/reviews' : '/tasks';
  const query = useQuery({
    queryKey: ['tasks', 'map-picker', user?.id, user?.role, page],
    queryFn: () => tasksApi.list({
      page, page_size: PAGE_SIZE, status: ['reviewing', 'done'], mine: !reviewer,
    }),
    enabled: Boolean(user && user.role !== 'admin'),
  });
  const data = query.data;
  const mapUrl = (id: string) => reviewer
    ? `/reviews/${encodeURIComponent(id)}`
    : `/tasks/${encodeURIComponent(id)}/edit`;

  const rows = useMemo(() => {
    const items = data?.items ?? [];
    const needle = keyword.trim().toLowerCase();
    return items.filter((task) => {
      if (statusFilter !== 'all' && task.status !== statusFilter) return false;
      if (!needle) return true;
      return (
        task.name.toLowerCase().includes(needle)
        || (task.assignee ?? '').toLowerCase().includes(needle)
      );
    });
  }, [data?.items, keyword, statusFilter]);

  const filtering = statusFilter !== 'all' || keyword.trim().length > 0;
  const clearFilters = () => {
    setKeyword('');
    setStatusFilter('all');
  };

  if (user?.role === 'admin') return <Navigate to="/archive" replace />;
  if (!query.isFetching && !query.isError && data?.total === 1 && data.items.length === 1) {
    return <Navigate to={mapUrl(data.items[0].id)} replace />;
  }

  const columns: Array<DataTableColumn<Task>> = [
    {
      key: 'name',
      header: '任务',
      render: (task) => (
        <Link to={mapUrl(task.id)} className="block min-w-0 group">
          <span className="block truncate font-medium text-ink group-hover:text-accent-ink">
            {task.name}
          </span>
          <span className="mt-0.5 block text-[11px] text-ink-3">
            {task.owner.username}
            {task.assignee ? ` · ${task.assignee}` : ''}
          </span>
        </Link>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: '120px',
      render: (task) => {
        const meta = TASK_STATUS_META[task.status];
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px] text-ink-2">
            <span className={`w-3 text-center ${meta.textClass}`} aria-hidden="true">
              {meta.glyph}
            </span>
            {statusLabel(task.status)}
            {task.status === 'done' ? <span className="text-ink-3">· 只读</span> : null}
          </span>
        );
      },
    },
    {
      key: 'version',
      header: '版本',
      width: '72px',
      render: (task) => (
        <span className="font-mono-tabular text-xs text-ink-2">v{task.current_version}</span>
      ),
    },
    {
      key: 'images',
      header: '影像',
      width: '72px',
      render: (task) => (
        <span className="font-mono-tabular text-xs text-ink-2">{task.image_count} 景</span>
      ),
    },
    {
      key: 'bbox',
      header: '测区范围（WGS84）',
      width: '320px',
      render: (task) => (
        <span className="whitespace-nowrap font-mono-tabular text-[11px] text-ink-3">
          {formatBBoxCompact(task.bbox)}
        </span>
      ),
    },
    {
      key: 'updated',
      header: '更新时间',
      width: '150px',
      render: (task) => (
        <span className="whitespace-nowrap font-mono-tabular text-[11.5px] text-ink-2">
          {formatDateTimeShort(task.updated_at)}
        </span>
      ),
    },
    {
      key: 'open',
      header: '操作',
      width: '96px',
      align: 'right',
      render: (task) => (
        <Link
          to={mapUrl(task.id)}
          className="inline-flex h-8 items-center gap-1 rounded-[var(--gis-radius-md)] border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-subtle"
        >
          {reviewer ? '审阅' : '编辑'}
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      ),
    },
  ];

  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  return (
    <section className="mx-auto w-full max-w-[1680px] px-5 py-5 lg:px-8">
      <PageHeader
        icon={<MapIcon className="h-4 w-4" />}
        title={t(reviewer ? 'nav_map_review' : 'nav_map_edit')}
        count={data ? `${data.total} 个任务` : undefined}
        description={
          reviewer
            ? (isEn
              ? 'Pick a submitted task to inspect its map read-only, or open the review workspace.'
              : '选择已提交审核的任务，以只读方式查看地图，或进入审阅工作台。')
            : (isEn
              ? 'Pick a task to open the map workspace. Tasks already delivered open read-only.'
              : '选择一个任务打开地图工作台；已审核通过的任务以只读方式打开。')
        }
        actions={
          <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
            {isEn ? 'Refresh' : '刷新'}
          </Button>
        }
      />

      <Toolbar
        left={
          <SearchInput
            value={keyword}
            onChange={setKeyword}
            placeholder={isEn ? 'Search task or assignee' : '搜索任务名称或责任人'}
            aria-label="搜索任务"
          />
        }
        right={
          <ToolbarSelect
            ariaLabel="按状态筛选"
            value={statusFilter}
            onChange={(value) => setStatusFilter(value as TaskStatus | 'all')}
            options={[
              { value: 'all', label: isEn ? 'All statuses' : '全部状态' },
              { value: 'reviewing', label: isEn ? 'In review' : '待审核' },
              { value: 'done', label: isEn ? 'Delivered' : '已交付' },
            ]}
          />
        }
      />

      {query.isError ? (
        <EmptyState
          icon={<Inbox className="h-6 w-6" />}
          title={isEn ? 'Unable to load task maps' : '暂时无法加载任务地图'}
          description={isEn ? 'Check the connection and retry.' : '请检查网络后重试。'}
          action={
            <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
              {isEn ? 'Retry' : '重试'}
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(task) => task.id}
          loading={query.isPending}
          empty={
            <EmptyState
              icon={<MapIcon className="h-6 w-6" />}
              title={
                filtering
                  ? (isEn ? 'No matching tasks' : '没有匹配的任务')
                  : (isEn ? 'No editable maps yet' : '还没有可打开的地图')
              }
              description={
                filtering
                  ? (isEn ? 'Clear the filters to see all available tasks.' : '清除筛选后可看到全部可用任务。')
                  : reviewer
                    ? (isEn ? 'Submitted tasks appear here once a surveyor sends them to review.' : '调查员提交审核后，任务会出现在这里。')
                    : (isEn ? 'Upload a GeoTIFF and run prediction to generate an editable map.' : '请先在调查任务中上传 GeoTIFF 并完成模型预测，生成图斑后即可编辑地图。')
              }
              action={
                filtering ? (
                  <Button variant="secondary" size="sm" onClick={clearFilters}>
                    {isEn ? 'Clear filters' : '清除筛选'}
                  </Button>
                ) : (
                  <Link
                    to={home}
                    className="inline-flex h-8 items-center justify-center rounded-[var(--gis-radius-md)] border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-subtle"
                  >
                    {t(reviewer ? 'nav_reviews' : 'nav_tasks')}
                  </Link>
                )
              }
            />
          }
          footer={
            data && data.total > PAGE_SIZE ? (
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs text-ink-2">
                <span className="font-mono-tabular">
                  {isEn ? `Page ${page} / ${totalPages}` : `第 ${page} / ${totalPages} 页`}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={page === 1}
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                  >
                    {isEn ? 'Previous' : '上一页'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={page * PAGE_SIZE >= data.total}
                    onClick={() => setPage((current) => current + 1)}
                  >
                    {isEn ? 'Next' : '下一页'}
                  </Button>
                </div>
              </div>
            ) : undefined
          }
        />
      )}
    </section>
  );
}
