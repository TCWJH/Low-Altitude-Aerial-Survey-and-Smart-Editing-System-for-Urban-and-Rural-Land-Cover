import { describe, expect, it } from 'vitest';

import {
  bboxCenterLatLng,
  bboxToLeafletBounds,
  formatImageResolution,
  geometryIntersectsBBox,
  leafletLatLngsToGeoJSON,
  ringToLatLngs,
  validatePolygonGeometry,
} from '../geo';

const ring: [number, number][] = [
  [120.0, 30.0],
  [120.01, 30.0],
  [120.01, 30.01],
  [120.0, 30.01],
  [120.0, 30.0],
];

describe('坐标转换（接口 [lng,lat] ↔ Leaflet [lat,lng]）', () => {
  it('bbox 转 Leaflet bounds 时经纬度换序', () => {
    expect(bboxToLeafletBounds([117.0, 30.3, 117.6, 30.7])).toEqual([
      [30.3, 117.0],
      [30.7, 117.6],
    ]);
  });

  it('bbox 中心点返回 [lat, lng]', () => {
    expect(bboxCenterLatLng([117.0, 30.0, 118.0, 31.0])).toEqual([30.5, 117.5]);
  });

  it('环坐标逐个换序', () => {
    expect(ringToLatLngs(ring)[0]).toEqual([30.0, 120.0]);
    expect(ringToLatLngs(ring)).toHaveLength(5);
  });

  it('Leaflet 顶点写回 GeoJSON 时自动闭合环并保留 7 位小数', () => {
    const geometry = leafletLatLngsToGeoJSON([
      { lat: 30.12345678, lng: 120.87654321 },
      { lat: 30.2, lng: 120.9 },
      { lat: 30.3, lng: 120.8 },
    ]);
    expect(geometry.type).toBe('Polygon');
    const ringOut = geometry.coordinates[0];
    expect(ringOut).toHaveLength(4);
    expect(ringOut[0]).toEqual([120.8765432, 30.1234568]);
    expect(ringOut[3]).toEqual(ringOut[0]);
  });
});

describe('几何校验（前端预校验，最终以后端为准）', () => {
  it('合法多边形通过', () => {
    expect(validatePolygonGeometry({ type: 'Polygon', coordinates: [ring] }).valid).toBe(true);
  });

  it('未闭合的环被拒绝', () => {
    const open = ring.slice(0, 4);
    const result = validatePolygonGeometry({ type: 'Polygon', coordinates: [open] });
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('未闭合');
  });

  it('顶点不足被拒绝', () => {
    const result = validatePolygonGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [120.0, 30.0],
          [120.01, 30.0],
          [120.0, 30.0],
        ],
      ],
    });
    expect(result.valid).toBe(false);
  });

  it('自相交（蝴蝶结）被拒绝', () => {
    // 蝴蝶结的有向面积恰好为 0，因此会被判为“退化或面积为零”；换一个面积非零的交叉环，
    // 才能真正走到自相交分支。两条都必须是 false，且给出可读原因。
    const bowtie: [number, number][] = [
      [120.0, 30.0],
      [120.01, 30.01],
      [120.01, 30.0],
      [120.0, 30.01],
      [120.0, 30.0],
    ];
    const degenerate = validatePolygonGeometry({ type: 'Polygon', coordinates: [bowtie] });
    expect(degenerate.valid).toBe(false);
    expect(degenerate.reason).toBeTruthy();

    // 这个环有一条边穿过对边，且面积非零，因此会走到自相交分支（而不是被判“面积为零”）。
    const crossing: [number, number][] = [
      [120.0, 30.0],
      [120.02, 30.0],
      [120.02, 30.02],
      [120.01, 29.99],
      [120.0, 30.02],
      [120.0, 30.0],
    ];
    const result = validatePolygonGeometry({ type: 'Polygon', coordinates: [crossing] });
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('自相交');
  });
});

describe('其它工具函数', () => {
  it('bbox 相交判断', () => {
    const geometry = { type: 'Polygon' as const, coordinates: [ring] };
    expect(geometryIntersectsBBox(geometry, [119.9, 29.9, 120.2, 30.2])).toBe(true);
    expect(geometryIntersectsBBox(geometry, [121.0, 31.0, 121.5, 31.5])).toBe(false);
  });

  it('分辨率格式化对空值与非法值返回占位符', () => {
    expect(formatImageResolution(null)).toBe('—');
    expect(formatImageResolution(0)).toBe('—');
    expect(formatImageResolution(0.15)).toContain('m/px');
    expect(formatImageResolution(0.0004)).toContain('<0.001');
  });
});
