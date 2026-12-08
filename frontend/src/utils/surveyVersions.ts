import type { Position } from 'geojson';
import type { Surface } from '../api/surveyTools';
import type { PolygonFeature } from '../types/api';

export interface ParcelChange {
  id: string;
  kind: '新增' | '移除' | '修改';
  labels: string[];
  before?: PolygonFeature;
  after?: PolygonFeature;
}

// GeoJSON permits a different first vertex, ring direction and order of holes.
function ringKey(ring: Position[]): string {
  const points = ring.slice(0, -1).map((p) => p.slice(0, 2).join(','));
  if (!points.length) return '';
  const start = points.reduce((best, p, i) => p < points[best] ? i : best, 0);
  const forward = points.map((_, i) => points[(start + i) % points.length]).join(';');
  const reverse = points.map((_, i) => points[(start - i + points.length) % points.length]).join(';');
  return forward < reverse ? forward : reverse;
}

function geometryKey(shape: Surface) {
  const polygons = shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;
  return polygons.map(([shell, ...holes]) => [ringKey(shell), ...holes.map(ringKey).sort()].join('|')).sort().join('/');
}

export function compareParcels(before: PolygonFeature[], after: PolygonFeature[]): ParcelChange[] {
  const remaining = new Map(before.map((parcel) => [parcel.id, parcel]));
  const changes: ParcelChange[] = [];
  for (const next of after) {
    const old = remaining.get(next.id);
    remaining.delete(next.id);
    if (!old) {
      changes.push({ id: next.id, kind: '新增', labels: [], after: next });
      continue;
    }
    const labels = [];
    if (old.properties.class_id !== next.properties.class_id) labels.push('类别');
    if (old.properties.updated_in_version !== next.properties.updated_in_version &&
        geometryKey(old.geometry) !== geometryKey(next.geometry)) labels.push('边界');
    if (old.properties.source !== next.properties.source || old.properties.confidence !== next.properties.confidence) labels.push('来源或置信度');
    if (labels.length) changes.push({ id: next.id, kind: '修改', labels, before: old, after: next });
  }
  for (const old of remaining.values()) changes.push({ id: old.id, kind: '移除', labels: [], before: old });
  return changes;
}
