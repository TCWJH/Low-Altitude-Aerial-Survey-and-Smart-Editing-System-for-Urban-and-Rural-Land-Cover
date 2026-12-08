import type { BuildingFeature, BuildingResult } from '../api/buildings';
import type { FieldDraft } from '../api/fieldwork';
import type { ImageItem } from '../types/api';

function representativePoint({ geometry }: BuildingFeature): [number, number] | null {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let point: [number, number] | null = null;
  let longest = 0;

  for (const rings of polygons) {
    if (!rings.length) continue;
    let bottom = Infinity;
    let top = -Infinity;
    for (const [, latitude] of rings[0]) {
      bottom = Math.min(bottom, latitude);
      top = Math.max(top, latitude);
    }
    if (!Number.isFinite(bottom) || !(top > bottom)) continue;
    const latitude = (bottom + top) / 2;
    const crossings: number[] = [];
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const [aLng, aLat] = ring[i - 1];
        const [bLng, bLat] = ring[i];
        if ((aLat > latitude) === (bLat > latitude)) continue;
        crossings.push(aLng + (bLng - aLng) * (latitude - aLat) / (bLat - aLat));
      }
    }
    // Sorted crossings delimit interior spans, including when the footprint has holes.
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const span = crossings[i + 1] - crossings[i];
      if (span <= longest) continue;
      longest = span;
      point = [(crossings[i] + crossings[i + 1]) / 2, latitude];
    }
  }

  return point;
}

export function makeBuildingFieldDraft(image: ImageItem, result: BuildingResult, feature: BuildingFeature): FieldDraft | null {
  const point = representativePoint(feature);
  if (!point) return null;
  const { building_id, area_m2 } = feature.properties;
  return {
    title: `建筑核查 ${building_id}`.slice(0, 100),
    point,
    category: 'built_up',
    priority: 'normal',
    detail: [
      `来自 ${result.model} 建筑提取候选 ${building_id}`,
      `源航片 ${image.filename}`,
      `模型轮廓面积 ${area_m2.toFixed(2)} ㎡`,
      '请现场确认该位置是否为建筑并记录结论。',
    ].join('\n').slice(0, 1000),
  };
}
