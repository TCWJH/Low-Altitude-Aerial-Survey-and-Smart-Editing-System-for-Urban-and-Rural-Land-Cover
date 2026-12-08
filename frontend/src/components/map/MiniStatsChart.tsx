import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { LAND_COVER_MAP } from '../../constants/landCover';
import { useI18n } from '../../i18n/translations';
import { useUiStore } from '../../stores/uiStore';
import type { Stats } from '../../types/api';

interface MiniStatsChartProps {
  stats: Stats;
}

export function MiniStatsChart({ stats }: MiniStatsChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const theme = useUiStore((s) => s.theme);
  const { lang, classLabel, t } = useI18n();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el);
    chartRef.current = chart;

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const isDark = theme === 'dark';
    const ordered = [...stats.items].reverse();

    chart.setOption({
      animationDuration: 220,
      grid: { top: 6, right: 44, bottom: 18, left: lang === 'en' ? 66 : 42 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: isDark ? '#161D29' : '#FFFFFF',
        borderColor: isDark ? '#2A3648' : '#E2E8F0',
        textStyle: { fontSize: 11, color: isDark ? '#E2E8F0' : '#1E293B' },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number };
          const idx = first?.dataIndex ?? 0;
          const item = ordered[idx];
          if (!item) return '';
          return `<div style="font-family:IBM Plex Mono,monospace;font-size:11px">
            <strong>${classLabel(item.class_id)}</strong> (#${item.class_id})<br/>
            ${t('col_area_mu')}: ${item.area_mu.toFixed(2)} ${t('unit_mu')} (${item.area_m2.toLocaleString('zh-CN')} m²)<br/>
            ${t('col_ratio')}: ${(item.ratio * 100).toFixed(1)}% · ${item.polygon_count}
          </div>`;
        },
      },
      xAxis: {
        type: 'value',
        axisLabel: {
          fontSize: 10,
          color: isDark ? '#94A3B8' : '#64748B',
          fontFamily: 'IBM Plex Mono, monospace',
        },
        splitLine: {
          lineStyle: { color: isDark ? '#243042' : '#EDF1F5' },
        },
      },
      yAxis: {
        type: 'category',
        data: ordered.map((item) => classLabel(item.class_id)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, color: isDark ? '#CBD5E1' : '#334155' },
      },
      series: [
        {
          type: 'bar',
          barWidth: 11,
          data: ordered.map((item) => ({
            value: Number(item.area_mu.toFixed(2)),
            itemStyle: {
              color: LAND_COVER_MAP[item.class_id].color,
              borderColor: LAND_COVER_MAP[item.class_id].borderColor,
              borderWidth: 0.5,
              borderRadius: [0, 2, 2, 0],
            },
          })),
          label: {
            show: true,
            position: 'right',
            fontSize: 10,
            color: isDark ? '#94A3B8' : '#475569',
            fontFamily: 'IBM Plex Mono, monospace',
            formatter: (p: { dataIndex: number }) => {
              const item = ordered[p.dataIndex];
              return item && item.ratio > 0 ? `${(item.ratio * 100).toFixed(0)}%` : '0%';
            },
          },
        },
      ],
    });
  }, [stats, theme, lang, classLabel, t]);

  return (
    <div
      ref={containerRef}
      className="w-full h-[184px]"
      aria-label="7-class land cover area distribution chart"
    />
  );
}
