import type { BBox } from '../types/api';

/**
 * 列表/详情里统一的"日期时间"格式：`2026-12-08 22:41`（需要秒时 `2026-12-08 22:41:07`）。
 * 后端时间都是带时区的 ISO 串，这里只做截断，不做时区换算——界面统一按浏览器本地时间展示，
 * 换算交给调用方在展示前处理（当前后端返回的已经是本地时区的字面量）。
 */
export function formatDateTime(iso: string | null | undefined, withSeconds = false): string {
  if (!iso) return '—';
  return iso.slice(0, withSeconds ? 19 : 16).replace('T', ' ');
}

/** 同上，但省掉年份：`12-08 22:41`，用于看板/时间线里年份不重要的位置。 */
export function formatMonthDayTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(5, 16).replace('T', ' ');
}

/** 只到日期：`2026-12-08`。 */
export function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

/** 经纬度包围盒 → `-121.782°E–-121.764°E, 38.537°N–38.546°N`，用于列表里的"测区范围"列。 */
export function formatBBoxCompact(bbox: BBox | null | undefined): string {
  if (!bbox) return '—';
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return `${minLng.toFixed(3)}°E–${maxLng.toFixed(3)}°E, ${minLat.toFixed(3)}°N–${maxLat.toFixed(3)}°N`;
}
