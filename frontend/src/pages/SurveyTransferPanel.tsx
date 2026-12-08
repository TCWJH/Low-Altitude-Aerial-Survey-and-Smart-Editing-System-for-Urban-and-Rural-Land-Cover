import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowUpRight, FileUp } from 'lucide-react';
import { GeoJSON } from 'react-leaflet';
import { Link } from 'react-router-dom';
import { deliveryApi, type PackageMode } from '../api/delivery';
import { surveyTools, type ParcelImport } from '../api/surveyTools';
import { DeliveryPreflight } from '../components/DeliveryPreflight';
import { SurveyMap } from '../components/SurveyMap';
import { canEditTaskPolygons, LAND_COVER_MAP } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import type { Task } from '../types/api';

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

const card = 'survey-panel space-y-4 rounded border border-line bg-surface p-4 md:p-5';
const field = 'min-h-9 rounded border border-line-strong bg-transparent px-2 text-sm';
const primary = 'inline-flex min-h-9 items-center justify-center gap-2 rounded bg-accent px-3 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50';
const secondary = 'inline-flex min-h-9 items-center justify-center gap-2 rounded border border-line-strong px-3 text-sm hover:border-accent disabled:cursor-not-allowed disabled:opacity-50';

export function SurveyTransferPanel({ task }: { task: Task }) {
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();
  const canImport = canEditTaskPolygons(task, user);
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState(0);
  const [plan, setPlan] = useState<ParcelImport | null>(null);
  const [feedback, setFeedback] = useState('');
  const [fileError, setFileError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [versionText, setVersionText] = useState('');
  const version = versionText ? Number(versionText) : task.current_version;
  const versionValid = Number.isInteger(version) && version >= 1 && version <= task.current_version;
  const preflight = useQuery({
    queryKey: ['delivery-preflight', task.id, version],
    queryFn: () => deliveryApi.preflight(task.id, version),
    enabled: versionValid,
  });

  const importCall = useMutation({
    mutationFn: ({ chosen, base, dryRun }: { chosen: File; base: number; dryRun: boolean }) =>
      surveyTools.importParcels(task.id, base, chosen, category, dryRun),
    onSuccess: (result, { dryRun }) => {
      if (dryRun) {
        setPlan(result);
        return;
      }
      setPlan(null);
      setFeedback(result.accepted
        ? `已写入 v${result.version}，新增 ${result.accepted} 个图斑，跳过 ${result.duplicates} 个重复图斑。`
        : '文件中的图斑已在当前成果中。');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      for (const key of ['task', 'tasks', 'polygons', 'versions', 'stats', 'survey-quality', 'delivery-preflight']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: () => {
      setPlan(null);
      void queryClient.invalidateQueries({ queryKey: ['task', task.id] });
    },
  });
  const download = useMutation({
    mutationFn: ({ selectedVersion, mode }: { selectedVersion: number; mode: PackageMode }) =>
      deliveryApi.download(task.id, selectedVersion, mode),
    onSuccess: (blob, { selectedVersion, mode }) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const release = mode === 'verified' ? '已核验' : '工作稿';
      link.download = `${task.name.replace(/[<>:"/\\|?*]/g, '_').slice(0, 80)}_v${selectedVersion}_${release}.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onError: (_, { selectedVersion }) => {
      void queryClient.invalidateQueries({ queryKey: ['delivery-preflight', task.id, selectedVersion] });
    },
  });
  const planIsCurrent = plan?.version === task.current_version;
  return <div className="space-y-4">
    <div className={canImport ? 'grid gap-4 lg:grid-cols-2' : ''}>
      {canImport && <section className={card}>
        <h2 className="flex items-center gap-2 font-semibold"><FileUp size={18} /> 导入已有调查图斑</h2>
        <p className="text-sm text-ink-2">选择 WGS 84 的 GeoJSON 面文件。每批最多 500 个图斑、5 MB。系统按 <code>class_id</code> 或 <code>cls_id</code> 读取类别。</p>
        <label className="grid gap-1 text-sm">
          GeoJSON 文件
          <input ref={fileInput} type="file" accept=".geojson,.json" className="block w-full text-sm"
            disabled={importCall.isPending} onChange={(event) => {
              const next = event.currentTarget.files?.[0] ?? null;
              setPlan(null);
              setFeedback('');
              importCall.reset();
              setFileError(next && next.size > 5 * 1024 * 1024 ? '文件超过 5 MB，请分批导入。' : '');
              setFile(next && next.size <= 5 * 1024 * 1024 ? next : null);
            }} />
        </label>
        <label className="grid gap-1 text-sm sm:max-w-xs">
          未标注类别的默认值
          <select className={field} value={category} disabled={importCall.isPending} onChange={(event) => {
            setCategory(Number(event.currentTarget.value));
            setPlan(null);
            importCall.reset();
          }}>
            <option value={0}>文件中必须提供类别</option>
            {Object.values(LAND_COVER_MAP).map((item) => <option key={item.class_id} value={item.class_id}>{item.label}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={secondary} disabled={!file || importCall.isPending}
            onClick={() => file && importCall.mutate({ chosen: file, base: task.current_version, dryRun: true })}>
            {importCall.isPending && importCall.variables?.dryRun ? '正在校验…' : '校验并预览'}
          </button>
          {plan && planIsCurrent && <button type="button" className={primary}
            disabled={!file || importCall.isPending || plan.accepted === 0}
            onClick={() => file && importCall.mutate({ chosen: file, base: plan.version, dryRun: false })}>
            {importCall.isPending ? '正在写入…' : `导入 ${plan.accepted} 个图斑`}
          </button>}
        </div>
        {plan && <p role="status" className="rounded bg-subtle p-3 text-sm">
          {planIsCurrent ? `可新增 ${plan.accepted} 个，跳过 ${plan.duplicates} 个重合图斑。导入记录在一个新版本中。`
            : '当前成果版本已变化，请重新校验文件。'}
        </p>}
        {(fileError || importCall.error) && <p role="alert" className="text-sm text-danger">{fileError || importCall.error?.message}</p>}
        {feedback && <p role="status" className="text-sm text-success">{feedback}{' '}
          <Link className="inline-flex items-center gap-1 underline" to={`/tasks/${task.id}/edit`}>查看地图 <ArrowUpRight size={14} /></Link>
        </p>}
      </section>}
      <section className={card}>
        <h2 className="flex items-center gap-2 font-semibold"><Archive size={18} /> 下载成果交付包</h2>
        <p className="text-sm text-ink-2">一个 ZIP 包含 GIS 图斑、分类面积表、中文报告和版本清单。已保存调查边界时附上质检图层，当前版本附上审核问题和已登记的巡查点。</p>
        <label className="grid gap-1 text-sm sm:max-w-xs">
          成果版本
          <input className={field} type="number" min={1} max={task.current_version} step={1}
            disabled={download.isPending} value={versionText || task.current_version}
            onChange={(event) => setVersionText(event.currentTarget.value)} />
        </label>
        {versionValid && preflight.isPending && <p role="status" className="text-sm text-ink-2">正在检查成果…</p>}
        {preflight.error && <p role="alert" className="text-sm text-danger">{preflight.error.message}</p>}
        {preflight.data && <DeliveryPreflight taskId={task.id} result={preflight.data} />}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={primary}
            disabled={!preflight.data?.verification_ready || preflight.isFetching || download.isPending}
            onClick={() => download.mutate({ selectedVersion: version, mode: 'verified' })}>
            {download.isPending && download.variables?.mode === 'verified' ? '正在核验并打包…' : '下载已核验 ZIP'}
          </button>
          <button type="button" className={secondary} disabled={!versionValid || download.isPending}
            onClick={() => download.mutate({ selectedVersion: version, mode: 'working_copy' })}>
            {download.isPending && download.variables?.mode === 'working_copy' ? '正在打包…' : '下载工作稿 ZIP'}
          </button>
          <button type="button" className={secondary} disabled={!versionValid || preflight.isFetching}
            onClick={() => { download.reset(); void preflight.refetch(); }}>
            重新检查
          </button>
        </div>
        {download.error && <p role="alert" className="text-sm text-danger">{download.error.message}</p>}
      </section>
    </div>
    {plan?.preview && plan.accepted > 0 && planIsCurrent && <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">待导入图斑与现有影像</h2>
        <ul aria-label="导入类别" className="flex flex-wrap gap-3 text-sm text-ink-2">
          {plan.classes.map(({ class_id, count }) => <li key={class_id} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: LAND_COVER_MAP[class_id]?.color }} />
            {LAND_COVER_MAP[class_id]?.label} {count} 个
          </li>)}
        </ul>
      </div>
      <SurveyMap task={task}>
        <GeoJSON data={plan.preview} style={(feature) => ({
          color: LAND_COVER_MAP[feature?.properties.class_id ?? 1]?.color ?? token('--gis-accent'),
          weight: 2, fillOpacity: .22,
        })} />
      </SurveyMap>
    </section>}
  </div>;
}
