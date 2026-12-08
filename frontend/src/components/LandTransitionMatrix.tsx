import { useId, useMemo, useState, type CSSProperties } from 'react';
import type { ChangeTransition, LandChangeResult } from '../api/fieldwork';
import { LAND_COVER_CLASSES, LAND_COVER_MAP } from '../constants/landCover';
import './landTransitionMatrix.css';

const classes = LAND_COVER_CLASSES.filter((item) => item.class_id !== 1);
const squareMetres = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const hectares = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const percentages = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const pair = (from: number, to: number) => `${from}-${to}`;

function areaLabel(area: number) {
  const ha = area / 10000;
  return ha > 0 && ha < .01 ? '<0.01' : hectares.format(ha);
}

function shareLabel(area: number, total: number) {
  const share = total > 0 ? area / total * 100 : 0;
  return share > 0 && share < .1 ? '<0.1%' : `${percentages.format(share)}%`;
}

function aggregate(entries: ChangeTransition[]) {
  const cells = new Map<string, ChangeTransition>();
  const start = Array<number>(8).fill(0);
  const end = Array<number>(8).fill(0);
  let maxChange = 0;
  let maxStable = 0;
  let total = 0;

  for (const entry of entries) {
    const { from_class, to_class, area_m2 } = entry;
    cells.set(pair(from_class, to_class), entry);
    start[from_class] += area_m2;
    end[to_class] += area_m2;
    total += area_m2;
    if (from_class === to_class) maxStable = Math.max(maxStable, area_m2);
    else maxChange = Math.max(maxChange, area_m2);
  }

  return { cells, start, end, maxChange, maxStable, total };
}

type Props = {
  result: LandChangeResult;
  selected: string;
  onSelect: (key: string) => void;
};

export function LandTransitionMatrix({ result, selected, onSelect }: Props) {
  const id = useId();
  const [unit, setUnit] = useState<'ha' | 'share'>('ha');
  const fullMatrix = Array.isArray(result.class_matrix);
  const entries = result.class_matrix ?? result.transitions;
  const { cells, start, end, maxChange, maxStable, total } = useMemo(() => aggregate(entries), [entries]);
  const active = cells.get(selected);
  const first = active ?? result.transitions[0];
  const maxNet = Math.max(...classes.map(({ class_id }) => Math.abs(end[class_id] - start[class_id])));
  const shownCandidates = active
    ? result.patches.filter((patch) => pair(patch.from_class, patch.to_class) === selected).length
    : 0;

  return <div className="land-matrix space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id={id + '-title'} className="font-semibold">地类转移矩阵</h2>
        <p id={id + '-note'} className="mt-1 text-xs text-slate-600">
          纵向为基期地类，横向为对照期。选择变化单元可筛选地图和巡查候选。
        </p>
      </div>
      <div className="land-matrix-mode inline-flex shrink-0 rounded" role="group" aria-label="矩阵显示单位">
        <button type="button" onClick={() => setUnit('ha')} aria-pressed={unit === 'ha'}>公顷</button>
        <button type="button" onClick={() => setUnit('share')} aria-pressed={unit === 'share'}>基期占比</button>
      </div>
    </div>
    {!fullMatrix && <p role="status" className="land-matrix-archive rounded px-2.5 py-2 text-xs">
      这条历史记录保存了变化面积。对角线标为未保存，合计与占比按已存的变化量计算。
    </p>}
    <div className="land-matrix-scroll" tabIndex={0} aria-labelledby={id + '-title'}>
      <table aria-describedby={id + '-note'}>
        <caption className="sr-only">基期至对照期地类面积矩阵</caption>
        <thead>
          <tr>
            <th scope="col" className="land-matrix-axis">基期 ↓</th>
            {classes.map((item) => <th key={item.class_id} scope="col">
              <span className="land-matrix-class" style={{ '--land-class': item.color } as CSSProperties}>
                {item.label}
              </span>
            </th>)}
            <th scope="col" className="land-matrix-total">基期合计</th>
          </tr>
        </thead>
        <tbody>
          {classes.map((from) => <tr key={from.class_id}>
            <th scope="row" className="land-matrix-axis">{from.label}</th>
            {classes.map((to) => {
              const key = pair(from.class_id, to.class_id);
              const area = cells.get(key)?.area_m2 ?? 0;
              const stable = from.class_id === to.class_id;
              const missing = stable && !fullMatrix;
              const scale = unit === 'share' ? start[from.class_id] : stable ? maxStable : maxChange;
              const intensity = area > 0 && scale > 0 ? 12 + 38 * Math.sqrt(area / scale) : 0;
              const description = `${from.label} → ${to.label}${missing ? '，面积未保存' : `，${squareMetres.format(area)} 平方米`}`;
              return <td key={to.class_id}>
                {!stable && area > 0
                  ? <button type="button" className="land-matrix-cell land-matrix-flow" aria-label={description}
                    title={description} aria-pressed={selected === key}
                    style={{ '--land-strength': `${intensity}%` } as CSSProperties}
                    onClick={() => onSelect(selected === key ? '' : key)}>
                    {unit === 'ha' ? areaLabel(area) : shareLabel(area, start[from.class_id])}
                  </button>
                  : <span className={`land-matrix-cell ${missing ? 'land-matrix-missing' : stable ? 'land-matrix-stable' : 'land-matrix-zero'}`}
                    aria-label={description} title={description}
                    style={{ '--land-strength': `${intensity}%` } as CSSProperties}>
                    {missing ? '—' : unit === 'ha' ? areaLabel(area) : shareLabel(area, start[from.class_id])}
                  </span>}
              </td>;
            })}
            <td className="land-matrix-total" title={`${squareMetres.format(start[from.class_id])} 平方米`}>
              {areaLabel(start[from.class_id])}
            </td>
          </tr>)}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="land-matrix-axis">对照期合计</th>
            {classes.map(({ class_id }) => <td key={class_id} className="land-matrix-total"
              title={`${squareMetres.format(end[class_id])} 平方米`}>{areaLabel(end[class_id])}</td>)}
            <td className="land-matrix-total" title={`${squareMetres.format(total)} 平方米`}>{areaLabel(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
      <span className="land-matrix-legend land-matrix-legend-flow">地类转移</span>
      <span className="land-matrix-legend land-matrix-legend-stable">地类一致</span>
      <span>合计单位为公顷 · 剔除类别冲突和待补测面积</span>
    </p>
    {first && <div className="land-matrix-insight rounded px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">
          {active ? '当前筛选' : '最大变化'} · {LAND_COVER_MAP[first.from_class].label} → {LAND_COVER_MAP[first.to_class].label}
        </p>
        <button className="text-xs underline underline-offset-2" type="button"
          onClick={() => onSelect(active ? '' : pair(first.from_class, first.to_class))}>
          {active ? '清除筛选' : '筛选此类'}
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-600" role="status">
        {squareMetres.format(first.area_m2)} ㎡{fullMatrix && ` · 占基期同类对比范围 ${shareLabel(first.area_m2, start[first.from_class])}`}
        {active && ` · 地图候选 ${shownCandidates} 处`}
      </p>
    </div>}
    <div>
      <h3 className="mb-2 text-xs font-semibold">各地类面积净增减 <span className="font-normal text-slate-600">对照期减基期 · 公顷</span></h3>
      {maxNet === 0
        ? <p className="text-xs text-slate-600">各地类净变化为 0。</p>
        : <ul className="space-y-1.5" aria-label="各地类面积净增减">
          {classes.map(({ class_id, label }) => {
            const difference = end[class_id] - start[class_id];
            const decrease = difference < 0;
            const prefix = decrease ? '−' : difference > 0 ? '+' : '';
            const length = 50 * Math.abs(difference) / maxNet;
            return <li key={class_id} className="land-matrix-net text-xs" title={`${label}净变化 ${squareMetres.format(difference)} 平方米`}>
              <span>{label}</span>
              <span className="land-matrix-net-track" aria-hidden="true">
                <span className={decrease ? 'land-matrix-net-loss' : 'land-matrix-net-gain'}
                  style={{ left: `${decrease ? 50 - length : 50}%`, width: `${length}%` }} />
              </span>
              <span className={decrease ? 'land-matrix-loss' : 'land-matrix-gain'}>
                {prefix}{areaLabel(Math.abs(difference))}
              </span>
            </li>;
          })}
        </ul>}
    </div>
  </div>;
}
