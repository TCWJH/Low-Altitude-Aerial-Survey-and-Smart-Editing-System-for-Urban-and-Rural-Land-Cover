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

/** 经纬度包围盒 → `-121.782°E–-121.764°E, 38.537°N–38.546°N`，用于列表里的"测区范围"列。 */
export function formatBBoxCompact(bbox: BBox | null | undefined): string {
  if (!bbox) return '—';
  return `${bbox[0].toFixed(3)}°E–${bbox[2].toFixed(3)}°E, ${bbox[1].toFixed(3)}°N–${bbox[3].toFixed(3)}°N`;
}
