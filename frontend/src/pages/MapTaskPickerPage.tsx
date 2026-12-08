import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { tasksApi } from '../api/endpoints';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';

const PAGE_SIZE = 20;

export function MapTaskPickerPage() {
  const user = useAuthStore((state) => state.user);
  const { lang, t, statusLabel } = useI18n();
  const [page, setPage] = useState(1);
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

  if (user?.role === 'admin') return <Navigate to="/archive" replace />;
  if (!query.isFetching && !query.isError && data?.total === 1 && data.items.length === 1) {
    return <Navigate to={mapUrl(data.items[0].id)} replace />;
  }

  return (
    <section className="mx-auto max-w-3xl px-5 py-6">
      <h1 className="mb-4 text-lg font-semibold">{t(reviewer ? 'nav_map_review' : 'nav_map_edit')}</h1>
      {query.isPending ? (
        <p role="status">{isEn ? 'Loading available maps…' : '正在加载可用地图…'}</p>
      ) : query.isError ? (
        <div role="alert">
          <p>{isEn ? 'Unable to load task maps.' : '暂时无法加载任务地图。'}</p>
          <button className="mt-2 underline" onClick={() => query.refetch()}>{isEn ? 'Retry' : '重试'}</button>
        </div>
      ) : data && (
        <>
          {data.total === 0 ? (
            <div className="rounded border border-[#E4E7EC] bg-white p-5">
              <p>{reviewer
                ? (isEn ? 'No task maps are available for review yet.' : '目前还没有可审阅的任务地图。')
                : (isEn ? 'Upload a GeoTIFF to a survey task and run prediction to generate an editable map.' : '请先在调查任务中上传 GeoTIFF 并完成模型预测，生成图斑后即可编辑地图。')}</p>
              <Link className="mt-3 inline-block text-[#1B4965] underline" to={home}>
                {t(reviewer ? 'nav_reviews' : 'nav_tasks')}
              </Link>
            </div>
          ) : (
            <>
              <p className="mb-2 text-sm text-[#52525B]">{isEn ? 'Select a task to open its map.' : '选择要打开地图的任务。'}</p>
              <ul className="divide-y divide-[#E4E7EC] rounded border border-[#E4E7EC] bg-white">
                {data.items.map((task) => (
                  <li key={task.id}>
                    <Link to={mapUrl(task.id)} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-[#F7F8FA]">
                      <span className="font-medium">{task.name}</span>
                      <span className="shrink-0 text-xs text-[#52525B]">
                        {task.status === 'done' ? (isEn ? 'Archived · Read only' : '已归档 · 只读') : statusLabel(task.status)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(page > 1 || data.total > PAGE_SIZE) && (
            <div className="mt-3 flex gap-4 text-sm">
              <button disabled={page === 1} onClick={() => setPage(page - 1)} className="disabled:opacity-40">{isEn ? 'Previous' : '上一页'}</button>
              <button disabled={page * PAGE_SIZE >= data.total} onClick={() => setPage(page + 1)} className="disabled:opacity-40">{isEn ? 'Next' : '下一页'}</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
