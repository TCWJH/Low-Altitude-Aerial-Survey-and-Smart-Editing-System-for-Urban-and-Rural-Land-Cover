import type { LatLngBoundsExpression, LatLngExpression } from 'leaflet';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import type { BBox, ClassId, PolygonFeature } from '../types/api';

export function formatImageResolution(meters: number | null): string {
  if (meters == null || !Number.isFinite(meters) || meters <= 0) return '—';
  const value = meters < 0.001 ? '<0.001' : meters.toLocaleString('zh-CN', { maximumFractionDigits: 3 });
  return `${value} m/px`;
}

/**
 * 坐标转换层：存储和接口一律采用 EPSG:4326 [lng, lat]；
 * 仅在地图渲染/编辑边界转换为 Leaflet [lat, lng]。
 */
export function bboxToLeafletBounds(bbox: BBox): LatLngBoundsExpression {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
}

export function bboxCenterLatLng(bbox: BBox): [number, number] {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return [(minLat + maxLat) / 2, (minLng + maxLng) / 2];
}

export function ringToLatLngs(ring: Position[]): [number, number][] {
  return ring.map(([lng, lat]) => [lat, lng]);
}

export function geometryToLeafletPositions(
  geometry: Polygon | MultiPolygon,
): LatLngExpression[][] | LatLngExpression[][][] {
  if (geometry.type === 'Polygon') {
    return geometry.coordinates.map(ringToLatLngs);
  }
  return geometry.coordinates.map((poly) => poly.map(ringToLatLngs));
}

interface LeafletLatLngLike {
  lat: number;
  lng: number;
}

function normalizeRingToGeoJSON(latlngs: LeafletLatLngLike[]): Position[] {
  const coords: Position[] = latlngs.map((pt) => [
    Number(pt.lng.toFixed(7)),
    Number(pt.lat.toFixed(7)),
  ]);
  if (coords.length > 0) {
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      coords.push([first[0], first[1]]);
    }
  }
  return coords;
}

/**
 * 将 Leaflet Polygon / MultiPolygon 图层的 getLatLngs() 结果转换回标准 EPSG:4326 GeoJSON
 */
export function leafletLatLngsToGeoJSON(raw: unknown): Polygon | MultiPolygon {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('几何节点为空');
  }

  // Case 1: LatLng[] (single outer ring)
  if (!Array.isArray(raw[0])) {
    return {
      type: 'Polygon',
      coordinates: [normalizeRingToGeoJSON(raw as LeafletLatLngLike[])],
    };
  }

  // Case 2: LatLng[][] (Polygon with optional holes)
  const firstInner = raw[0] as unknown[];
  if (firstInner.length > 0 && !Array.isArray(firstInner[0])) {
    return {
      type: 'Polygon',
      coordinates: (raw as LeafletLatLngLike[][]).map(normalizeRingToGeoJSON),
    };
  }

  // Case 3: LatLng[][][] (MultiPolygon)
  return {
    type: 'MultiPolygon',
    coordinates: (raw as LeafletLatLngLike[][][]).map((poly) =>
      poly.map(normalizeRingToGeoJSON),
    ),
  };
}

/**
 * 检查两点线段是否相交（用于前端几何自相交预校验）
 */
function segmentsIntersect(a1: Position, a2: Position, b1: Position, b2: Position): boolean {
  const ccw = (p1: Position, p2: Position, p3: Position) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
  return (
    ccw(a1, b1, b2) !== ccw(a2, b1, b2) &&
    ccw(a1, a2, b1) !== ccw(a1, a2, b2)
  );
}

function ringHasSelfIntersection(ring: Position[]): boolean {
  const n = ring.length - 1; // last equals first
  if (n < 3) return true;
  for (let i = 0; i < n; i++) {
    const a1 = ring[i];
    const a2 = ring[i + 1];
    for (let j = i + 2; j < n; j++) {
      // Skip adjacent closing edge
      if (i === 0 && j === n - 1) continue;
      const b1 = ring[j];
      const b2 = ring[j + 1];
      if (segmentsIntersect(a1, a2, b1, b2)) {
        return true;
      }
    }
  }
  return false;
}

function ringShoelaceMagnitude(ring: Position[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(sum) / 2;
}

/**
 * 前端几何预检查（契约 §4.5）：闭合、顶点数、非零几何、无自相交
 * 注意：仅用于校验几何合法性，不用于计算真实地理面积。
 */
export function validatePolygonGeometry(geometry: Polygon | MultiPolygon): {
  valid: boolean;
  reason?: string;
} {
  const polygons =
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;

  if (polygons.length === 0) {
    return { valid: false, reason: '几何不能为空' };
  }

  for (const poly of polygons) {
    if (!poly || poly.length === 0) {
      return { valid: false, reason: '多边形外环缺失' };
    }
    for (const ring of poly) {
      if (ring.length < 4) {
        return { valid: false, reason: '多边形至少需要 3 个不重复顶点并闭合' };
      }
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        return { valid: false, reason: '多边形边界未闭合' };
      }
      if (ringShoelaceMagnitude(ring) < 1e-12) {
        return { valid: false, reason: '多边形退化或面积为零' };
      }
      if (ringHasSelfIntersection(ring)) {
        return { valid: false, reason: '多边形存在自相交边界，请调整顶点后再保存' };
      }
    }
  }

  return { valid: true };
}

/**
 * 统计一个图斑的顶点数。
 * AI 分割出的建筑轮廓经常有几百到上万个顶点，Geoman 的顶点手柄是"一个顶点一个 DOM 节点"，
 * 全部渲染出来会直接拖垮浏览器，所以编辑器按顶点数决定要不要自动开启顶点编辑。
 */
export function countVertices(geometry: Polygon | MultiPolygon): number {
  let total = 0;
  const countRing = (ring: Position[]) => {
    total += ring.length;
  };
  if (geometry.type === 'Polygon') {
    geometry.coordinates.forEach(countRing);
  } else {
    geometry.coordinates.forEach((polygon) => polygon.forEach(countRing));
  }
  return total;
}

export function geometryIntersectsBBox(geometry: Polygon | MultiPolygon, bbox: BBox): boolean {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  let gMinLng = Infinity;
  let gMinLat = Infinity;
  let gMaxLng = -Infinity;
  let gMaxLat = -Infinity;

  const visitRing = (ring: Position[]) => {
    for (const [lng, lat] of ring) {
      if (lng < gMinLng) gMinLng = lng;
      if (lng > gMaxLng) gMaxLng = lng;
      if (lat < gMinLat) gMinLat = lat;
      if (lat > gMaxLat) gMaxLat = lat;
    }
  };

  if (geometry.type === 'Polygon') {
    geometry.coordinates.forEach(visitRing);
  } else {
    geometry.coordinates.forEach((p) => p.forEach(visitRing));
  }

  return !(gMaxLng < minLng || gMinLng > maxLng || gMaxLat < minLat || gMinLat > maxLat);
}

/**
 * 合成高拟真无人机航拍正射演示影像（Mock 阶段模拟 GET /api/v1/images/{id}/preview）
 * - 有效像元外采用透明 Alpha（模拟真实 GeoTIFF Nodata 掩膜），避免在参考底图上盖出突兀的深色矩形块
 * - 严格按 bbox 将地表纹理绘制在对应像素位置，与 7 类矢量多边形精确配准
 */
export function generateSyntheticOrthoPreview(
  bbox: BBox,
  features: PolygonFeature[],
  seedSalt: string,
): string {
  if (typeof document === 'undefined') return '';
  const width = 1024;
  const height = 768;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Transparent nodata canvas — only valid surveyed features & subtle flight-strip frame render
  ctx.clearRect(0, 0, width, height);

  const [minLng, minLat, maxLng, maxLat] = bbox;
  const lngSpan = maxLng - minLng || 0.01;
  const latSpan = maxLat - minLat || 0.01;

  const toCanvas = (lng: number, lat: number): [number, number] => [
    ((lng - minLng) / lngSpan) * width,
    ((maxLat - lat) / latSpan) * height,
  ];

  // Deterministic PRNG for texture consistency
  let seed = 0;
  for (let i = 0; i < seedSalt.length; i++) {
    seed = (seed * 31 + seedSalt.charCodeAt(i)) >>> 0;
  }
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const drawFeaturePath = (geom: Polygon | MultiPolygon) => {
    ctx.beginPath();
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    for (const poly of polys) {
      for (const ring of poly) {
        ring.forEach(([lng, lat], idx) => {
          const [cx, cy] = toCanvas(lng, lat);
          if (idx === 0) ctx.moveTo(cx, cy);
          else ctx.lineTo(cx, cy);
        });
        ctx.closePath();
      }
    }
  };

  // Natural daylight UAV orthomosaic palette (high clarity, blends naturally with Carto/OSM/Satellite)
  const texturePalette: Record<ClassId, { base: string; stroke: string }> = {
    1: { base: 'rgba(205, 208, 204, 0.72)', stroke: 'rgba(148, 154, 150, 0.55)' },
    2: { base: 'rgba(218, 214, 206, 0.88)', stroke: 'rgba(92, 88, 82, 0.65)' },
    3: { base: 'rgba(116, 122, 130, 0.84)', stroke: 'rgba(78, 84, 92, 0.65)' },
    4: { base: 'rgba(72, 136, 168, 0.82)', stroke: 'rgba(46, 102, 132, 0.6)' },
    5: { base: 'rgba(186, 171, 136, 0.78)', stroke: 'rgba(142, 128, 96, 0.55)' },
    6: { base: 'rgba(112, 148, 94, 0.72)', stroke: 'rgba(76, 110, 62, 0.5)' },
    7: { base: 'rgba(162, 178, 108, 0.76)', stroke: 'rgba(122, 138, 76, 0.52)' },
  };

  const drawOrder: Record<ClassId, number> = { 1: 0, 7: 1, 5: 2, 6: 3, 4: 4, 3: 5, 2: 6 };
  const sorted = [...features].sort(
    (a, b) => drawOrder[a.properties.class_id] - drawOrder[b.properties.class_id],
  );

  for (const f of sorted) {
    // Low-confidence barren demo parcel actually shows a terracotta building roof on aerial imagery
    const isMisclassifiedRoof =
      f.properties.class_id === 5 &&
      f.properties.confidence !== null &&
      f.properties.confidence < 0.45 &&
      f.properties.source === 'ai';

    const visualClass: ClassId = isMisclassifiedRoof ? 2 : f.properties.class_id;
    const pal = texturePalette[visualClass];

    ctx.save();
    drawFeaturePath(f.geometry);
    ctx.fillStyle = pal.base;
    ctx.fill();
    ctx.clip();

    if (visualClass === 7) {
      // Sunlit agricultural crop furrows
      ctx.strokeStyle = 'rgba(232, 238, 182, 0.42)';
      ctx.lineWidth = 2;
      for (let x = -height; x < width + height; x += 11) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + height * 0.28, height);
        ctx.stroke();
      }
    } else if (visualClass === 6) {
      // Natural woodland canopy texture
      for (let i = 0; i < 160; i++) {
        const cx = rand() * width;
        const cy = rand() * height;
        const cr = 5 + rand() * 12;
        ctx.fillStyle = rand() > 0.45 ? 'rgba(72, 112, 62, 0.30)' : 'rgba(148, 178, 114, 0.26)';
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (visualClass === 4) {
      // Subtle water current ripples
      ctx.strokeStyle = 'rgba(196, 228, 244, 0.34)';
      ctx.lineWidth = 1.4;
      for (let y = 0; y < height; y += 13) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(width * 0.3, y + 3, width * 0.65, y - 3, width, y);
        ctx.stroke();
      }
    } else if (visualClass === 2) {
      // Crisp daylight roof paneling (warm terracotta for misclassified station canopy)
      ctx.fillStyle = isMisclassifiedRoof ? 'rgba(206, 108, 92, 0.88)' : 'rgba(224, 220, 214, 0.88)';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.lineWidth = 1;
      for (let x = 0; x < width; x += 14) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    } else if (visualClass === 3) {
      // Asphalt road sheen
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      for (let i = 0; i < 90; i++) {
        ctx.fillRect(rand() * width, rand() * height, 4, 2);
      }
    }

    ctx.restore();

    ctx.save();
    drawFeaturePath(f.geometry);
    ctx.strokeStyle = pal.stroke;
    ctx.lineWidth = visualClass === 2 ? 1.6 : 0.9;
    ctx.stroke();
    ctx.restore();
  }

  // Subtle dashed flight-strip boundary frame + corner registration ticks (clean technical look)
  ctx.strokeStyle = 'rgba(27, 73, 101, 0.32)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(2, 2, width - 4, height - 4);
  ctx.setLineDash([]);

  const tick = 14;
  ctx.strokeStyle = 'rgba(27, 73, 101, 0.58)';
  ctx.lineWidth = 2;
  const corners: Array<[number, number, number, number]> = [
    [2, 2, 1, 1],
    [width - 2, 2, -1, 1],
    [2, height - 2, 1, -1],
    [width - 2, height - 2, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * tick);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + dx * tick, cy);
    ctx.stroke();
  }

  return canvas.toDataURL('image/png');
}
