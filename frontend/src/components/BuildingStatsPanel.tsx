import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import { createSearchParams, Link } from 'react-router-dom';
import { buildingsApi } from '../api/buildings';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import type { Task } from '../types/api';

const labels = {
  zh: {
    heading: '建筑提取统计', intro: '按航片展示已保存的核验成果。航片可能重叠，面积按景列出。',
    image: '源航片', model: '模型', parameters: '阈值 / 最小面积', candidates: '候选数',
    retained: '保留数', area: '保留面积（㎡）', actions: '操作', review: '查看轮廓',
    loading: '正在读取建筑统计…', error: '建筑统计读取失败', retry: '重试',
    empty: '当前账号在本任务尚无已保存的建筑提取成果。', start: '打开建筑提取',
  },
  en: {
    heading: 'Building extraction statistics', intro: 'Saved review results by image. Images may overlap, so areas are shown per image.',
    image: 'Source image', model: 'Model', parameters: 'Threshold / minimum area', candidates: 'Candidates',
    retained: 'Retained', area: 'Retained area (m²)', actions: 'Actions', review: 'View footprints',
    loading: 'Loading building statistics…', error: 'Could not load building statistics', retry: 'Retry',
    empty: 'This account has no saved building extractions for this task.', start: 'Open building extraction',
  },
};

function workspaceLink(taskId: string, imageId?: string) {
  return { pathname: '/buildings', search: createSearchParams({ taskId, ...(imageId ? { imageId } : {}) }).toString() };
}

export function BuildingStatsPanel({ task }: { task: Task }) {
  const { lang } = useI18n();
  const text = labels[lang];
  const userId = useAuthStore((state) => state.user?.id);
  const stats = useQuery({ queryKey: ['building-stats', userId, task.id], queryFn: () => buildingsApi.stats(task.id), enabled: !!userId });
  const format = (value: number) => value.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en', { maximumFractionDigits: 2 });
  return <section className="mt-5 space-y-3 rounded border border-slate-200 bg-white p-4" aria-labelledby="building-stats-heading">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id="building-stats-heading" className="inline-flex items-center gap-2 text-[14px] font-semibold text-slate-900">
          <Building2 className="h-4 w-4 text-[#0F4C81]" aria-hidden="true" />{text.heading}
        </h2>
        <p className="text-xs text-slate-600">{text.intro}</p>
      </div>
      <Link to={workspaceLink(task.id)} className="text-xs font-semibold underline">{text.start}</Link>
    </header>
    {stats.isPending && <p className="text-sm text-slate-600" role="status">{text.loading}</p>}
    {stats.isError && <p className="text-sm text-red-700" role="alert">
      {text.error} · {stats.error.message} <button type="button" className="ml-2 underline" onClick={() => void stats.refetch()}>{text.retry}</button>
    </p>}
    {stats.data?.items.length === 0 && <p className="text-sm text-slate-600">{text.empty}</p>}
    {Boolean(stats.data?.items.length) && <div className="overflow-x-auto">
      <table className="w-full min-w-[680px] text-left text-xs" aria-labelledby="building-stats-heading">
        <thead className="border-y border-slate-200 bg-slate-50 text-slate-700"><tr>
          {[text.image, text.model, text.parameters, text.candidates, text.retained, text.area, text.actions].map((label) => (
            <th scope="col" key={label} className="px-2.5 py-2 font-medium">{label}</th>
          ))}
        </tr></thead>
        <tbody className="divide-y divide-slate-200">
          {stats.data?.items.map((row) => <tr key={row.image_id}>
            <th scope="row" className="max-w-48 break-words px-2.5 py-2 font-medium">{row.filename}</th>
            <td className="max-w-40 break-words px-2.5 py-2">{row.model}</td>
            <td className="whitespace-nowrap px-2.5 py-2">{format(row.threshold)} / {format(row.min_area_m2)} m²</td>
            <td className="px-2.5 py-2">{format(row.candidate_count)}</td><td className="px-2.5 py-2">{format(row.retained_count)}</td>
            <td className="px-2.5 py-2">{format(row.retained_area_m2)}</td>
            <td className="whitespace-nowrap px-2.5 py-2"><Link className="font-semibold underline" to={workspaceLink(task.id, row.image_id)}
              aria-label={`${text.review} ${row.filename}`}>{text.review}</Link></td>
          </tr>)}
        </tbody>
      </table>
    </div>}
  </section>;
}
