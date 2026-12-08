import { describe, expect, it } from 'vitest';

import type { PolygonFeature } from '../../types/api';
import { compareParcels } from '../surveyVersions';

function polygon(
  id: string,
  classId: number,
  updatedInVersion: number,
  coordinates: [number, number][],
  source: 'ai' | 'manual' = 'manual',
  confidence: number | null = null,
): PolygonFeature {
  const ring = [...coordinates, coordinates[0]];
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: {
      id,
      class_id: classId,
      confidence,
      source,
      area_m2: 100,
      area_mu: 0.15,
      version: updatedInVersion,
      updated_in_version: updatedInVersion,
      modified_by: null,
      modified_at: '2026-12-09T00:00:00Z',
      reason: null,
    },
  } as PolygonFeature;
}

const square: [number, number][] = [
  [120.0, 30.0],
  [120.01, 30.0],
  [120.01, 30.01],
  [120.0, 30.01],
];

describe('compareParcels 版本差异比较', () => {
  it('按 id 识别新增与移除', () => {
    const before = [polygon('a', 2, 1, square)];
    const after = [polygon('b', 3, 2, square)];
    const changes = compareParcels(before, after);

    expect(changes.map((c) => [c.id, c.kind])).toEqual([
      ['b', '新增'],
      ['a', '移除'],
    ]);
  });

  it('类别变化标记为「类别」', () => {
    const changes = compareParcels([polygon('a', 2, 1, square)], [polygon('a', 4, 2, square)]);
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('修改');
    expect(changes[0].labels).toContain('类别');
    expect(changes[0].labels).not.toContain('边界');
  });

  it('几何相同但版本号变化时不误报「边界」', () => {
    const changes = compareParcels([polygon('a', 2, 1, square)], [polygon('a', 2, 2, square)]);
    expect(changes).toHaveLength(0);
  });

  it('起点不同但形状相同的环被视为同一条边界', () => {
    const rotated: [number, number][] = [
      [120.01, 30.0],
      [120.01, 30.01],
      [120.0, 30.01],
      [120.0, 30.0],
    ];
    const changes = compareParcels([polygon('a', 2, 1, square)], [polygon('a', 2, 2, rotated)]);
    expect(changes).toHaveLength(0);
  });

  it('来源与置信度变化会被标记', () => {
    const changes = compareParcels(
      [polygon('a', 2, 1, square, 'ai', 0.82)],
      [polygon('a', 2, 2, square, 'manual', null)],
    );
    expect(changes[0].labels).toContain('来源或置信度');
  });
});
