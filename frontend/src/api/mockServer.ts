import type { MultiPolygon, Polygon, Position } from 'geojson';
import {
  ALL_CLASS_IDS,
  canDeleteTask,
  canEditTaskPolygons,
  canReviewTask,
  canSubmitTaskReview,
  canViewTaskPolygons,
} from '../constants/landCover';
import {
  ApiError,
  type BBox,
  type ClassId,
  type CreatePolygonRequest,
  type CreateTaskRequest,
  type ImageItem,
  type ImageUploadFailure,
  type ImageUploadResponse,
  type PaginatedResponse,
  type PolygonCollection,
  type PolygonDeleteResponse,
  type PolygonFeature,
  type PolygonWriteResponse,
  type Progress,
  type ReviewRecord,
  type StartInferenceRequest,
  type StartInferenceResponse,
  type Stats,
  type StatsItem,
  type LoginRequest,
  type LoginResponse,
  type Task,
  type TaskListParams,
  type UpdatePolygonRequest,
  type UpdateTaskRequest,
  type User,
  type Version,
} from '../types/api';
import {
  generateSyntheticOrthoPreview,
  geometryIntersectsBBox,
  validatePolygonGeometry,
} from '../utils/geo';
import {
  parseGeoTiffFile,
  parseStandardImageGeo,
  type ParsedGeoSource,
} from '../utils/geotiffParser';

/**
 * 后端 Mock 模拟器（仅在 USE_MOCK=true 时由 src/api/endpoints.ts 调用）
 * - 严格遵守接口契约 v1.0 字段（snake_case）、状态机、错误码（403/404/409/422）
 * - 面积数值由“模拟后端”统一返回，前端页面绝不自行计算面积；UI 上明确标注为 Mock 演示数据
 */

const MU_DIVISOR = 666.6667;

export const DEMO_USERS: User[] = [
  {
    id: 'u-surveyor-wang',
    username: 'wang_surveyor',
    role: 'surveyor',
    display_name: '王明远',
    is_active: true,
    created_at: '2026-10-12T09:00:00+08:00',
  },
  {
    id: 'u-reviewer-li',
    username: 'li_reviewer',
    role: 'reviewer',
    display_name: '李静怡',
    is_active: true,
    created_at: '2026-10-10T09:00:00+08:00',
  },
  {
    id: 'u-admin-001',
    username: 'admin',
    role: 'admin',
    display_name: '陈志强',
    is_active: true,
    created_at: '2026-10-01T08:00:00+08:00',
  },
  {
    id: 'u-surveyor-zhang',
    username: 'zhang_surveyor',
    role: 'surveyor',
    display_name: '张浩然',
    is_active: true,
    created_at: '2026-10-15T10:30:00+08:00',
  },
];

export const DEMO_CREDENTIALS: Record<string, string> = {
  admin: 'admin123',
  wang_surveyor: '123456',
  li_reviewer: '123456',
  zhang_surveyor: '123456',
};

function nowIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}+08:00`;
}

function makeUuid(prefix: string): string {
  const rand = Math.random().toString(16).slice(2, 10);
  const ts = Date.now().toString(16).slice(-6);
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Mock 后端演示面积生成（模拟 PostGIS fn_area_m2 返回值；前端不参与面积计算）
 */
function mockBackendDemoAreaM2(geometry: Polygon | MultiPolygon): number {
  const ringAreaApprox = (ring: Position[]): number => {
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[i + 1];
      sum += x1 * y2 - x2 * y1;
    }
    // 演示换算系数（非精确 EPSG:4526 投影，仅供 Mock 演示）
    return Math.abs(sum) * 0.5 * 9.52e9;
  };

  let total = 0;
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const poly of polys) {
    if (poly.length > 0) {
      total += ringAreaApprox(poly[0]);
      for (let h = 1; h < poly.length; h++) {
        total = Math.max(0, total - ringAreaApprox(poly[h]));
      }
    }
  }
  return Number(Math.max(12.5, total).toFixed(2));
}

function toAreaPair(areaM2: number): { area_m2: number; area_mu: number } {
  const m2 = Number(areaM2.toFixed(2));
  const mu = Number((m2 / MU_DIVISOR).toFixed(4));
  return { area_m2: m2, area_mu: mu };
}

function makeSeedFeature(
  id: string,
  classId: ClassId,
  geometry: Polygon,
  opts: {
    confidence: number | null;
    source: 'ai' | 'manual';
    version: number;
    updatedInVersion: number;
    modifiedBy: { id: string; username: string } | null;
    modifiedAt: string;
    reason: string | null;
    areaM2Override?: number;
  },
): PolygonFeature {
  const { area_m2, area_mu } = toAreaPair(
    opts.areaM2Override ?? mockBackendDemoAreaM2(geometry),
  );
  return {
    type: 'Feature',
    id,
    geometry,
    properties: {
      id,
      class_id: classId,
      confidence: opts.confidence,
      source: opts.source,
      area_m2,
      area_mu,
      version: opts.version,
      updated_in_version: opts.updatedInVersion,
      modified_by: opts.modifiedBy,
      modified_at: opts.modifiedAt,
      reason: opts.reason,
    },
  };
}

// --- Seed Data: Task 1 (余杭良渚城乡结合部 - reviewing, v3, aligned to real Liangzhu OSM/Satellite terrain) ---
const TASK1_ID = 't-2026-yuhang-01';
const TASK1_BBOX: BBox = [120.0082, 30.3668, 120.0252, 30.3792];

const TASK1_SEED_POLYGONS: PolygonFeature[] = [
  // 植被 (class_id = 6) — 西南侧大雄山丘陵林地（贴合良渚大道西侧真实山体轮廓）
  makeSeedFeature(
    'poly-yh-14',
    6,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0086, 30.3782],
          [120.0114, 30.3786],
          [120.0130, 30.3768],
          [120.0145, 30.3752],
          [120.0156, 30.3738],
          [120.0142, 30.3726],
          [120.0124, 30.3728],
          [120.0102, 30.3738],
          [120.0088, 30.3758],
          [120.0086, 30.3782],
        ],
      ],
    },
    {
      confidence: 0.94,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-15',
    6,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0088, 30.3736],
          [120.0112, 30.3729],
          [120.0138, 30.3724],
          [120.0148, 30.3711],
          [120.0140, 30.3694],
          [120.0122, 30.3682],
          [120.0100, 30.3684],
          [120.0086, 30.3702],
          [120.0088, 30.3736],
        ],
      ],
    },
    {
      confidence: 0.46,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),

  // 道路 (class_id = 3) — 良渚大道 (G104) 西北-东南向主干道 & 南侧玉鸟街/大陆路支路
  makeSeedFeature(
    'poly-yh-06',
    3,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0122, 30.3789],
          [120.0131, 30.3789],
          [120.0168, 30.3762],
          [120.0204, 30.3737],
          [120.0246, 30.3709],
          [120.0242, 30.3702],
          [120.0199, 30.3730],
          [120.0162, 30.3755],
          [120.0122, 30.3789],
        ],
      ],
    },
    {
      confidence: 0.93,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-07',
    3,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0144, 30.3684],
          [120.0180, 30.3688],
          [120.0216, 30.3694],
          [120.0242, 30.3702],
          [120.0240, 30.3696],
          [120.0214, 30.3688],
          [120.0178, 30.3682],
          [120.0143, 30.3679],
          [120.0144, 30.3684],
        ],
      ],
    },
    {
      confidence: 0.87,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),

  // 农田 (class_id = 7) — 良渚大道北侧谷地农田与生态苗圃（不规则梯田/田块边界）
  makeSeedFeature(
    'poly-yh-01',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0135, 30.3787],
          [120.0174, 30.3789],
          [120.0183, 30.3772],
          [120.0168, 30.3765],
          [120.0135, 30.3787],
        ],
      ],
    },
    {
      confidence: 0.94,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-02',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0181, 30.3788],
          [120.0218, 30.3786],
          [120.0226, 30.3767],
          [120.0196, 30.3758],
          [120.0185, 30.3771],
          [120.0181, 30.3788],
        ],
      ],
    },
    {
      confidence: 0.91,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-03',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0148, 30.3724],
          [120.0166, 30.3738],
          [120.0182, 30.3727],
          [120.0170, 30.3711],
          [120.0151, 30.3712],
          [120.0148, 30.3724],
        ],
      ],
    },
    {
      confidence: 0.88,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),

  // 建筑 (class_id = 2) — 白鹭郡北、随园嘉树与良渚大道沿线斜向建筑群（贴合真实街区方位角）
  makeSeedFeature(
    'poly-yh-08',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0150, 30.3706],
          [120.0178, 30.3708],
          [120.0182, 30.3691],
          [120.0147, 30.3688],
          [120.0150, 30.3706],
        ],
      ],
    },
    {
      confidence: 0.95,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-09',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0186, 30.3716],
          [120.0216, 30.3719],
          [120.0226, 30.3702],
          [120.0190, 30.3695],
          [120.0186, 30.3716],
        ],
      ],
    },
    {
      confidence: 0.93,
      source: 'manual',
      version: 3,
      updatedInVersion: 2,
      modifiedBy: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      modifiedAt: '2026-12-05T15:24:00+08:00',
      reason: '补正随园组团东侧新建连廊与屋顶边界',
    },
  ),
  makeSeedFeature(
    'poly-yh-10',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0156, 30.3680],
          [120.0195, 30.3684],
          [120.0198, 30.3672],
          [120.0159, 30.3670],
          [120.0156, 30.3680],
        ],
      ],
    },
    {
      confidence: 0.91,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-11',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0204, 30.3746],
          [120.0224, 30.3752],
          [120.0230, 30.3738],
          [120.0210, 30.3733],
          [120.0204, 30.3746],
        ],
      ],
    },
    {
      confidence: 0.87,
      source: 'manual',
      version: 3,
      updatedInVersion: 3,
      modifiedBy: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      modifiedAt: '2026-12-06T09:18:00+08:00',
      reason: '人工复核美丽洲路侧配套建筑边界',
    },
  ),

  // 水体 (class_id = 4) — 东侧良渚港河道段 & 山麓蓄水景观塘
  makeSeedFeature(
    'poly-yh-04',
    4,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0231, 30.3778],
          [120.0241, 30.3779],
          [120.0246, 30.3756],
          [120.0243, 30.3730],
          [120.0249, 30.3712],
          [120.0239, 30.3714],
          [120.0233, 30.3734],
          [120.0235, 30.3756],
          [120.0231, 30.3778],
        ],
      ],
    },
    {
      confidence: 0.96,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-05',
    4,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0118, 30.3745],
          [120.0135, 30.3747],
          [120.0141, 30.3737],
          [120.0127, 30.3733],
          [120.0115, 30.3738],
          [120.0118, 30.3745],
        ],
      ],
    },
    {
      confidence: 0.92,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),

  // 裸地 (class_id = 5) — poly-yh-12 为良渚大道北侧低置信度误判示例（加油站顶棚被误判为裸地）
  makeSeedFeature(
    'poly-yh-12',
    5,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0172, 30.3762],
          [120.0189, 30.3765],
          [120.0196, 30.3752],
          [120.0180, 30.3748],
          [120.0172, 30.3762],
        ],
      ],
    },
    {
      confidence: 0.41,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-yh-13',
    5,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0186, 30.3734],
          [120.0204, 30.3728],
          [120.0195, 30.3718],
          [120.0179, 30.3723],
          [120.0186, 30.3734],
        ],
      ],
    },
    {
      confidence: 0.78,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),

  // 背景 (class_id = 1) — 玉鸟街南侧硬化停车场/广场
  makeSeedFeature(
    'poly-yh-16',
    1,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0202, 30.3685],
          [120.0226, 30.3688],
          [120.0229, 30.3676],
          [120.0204, 30.3673],
          [120.0202, 30.3685],
        ],
      ],
    },
    {
      confidence: 0.69,
      source: 'ai',
      version: 3,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T10:12:00+08:00',
      reason: null,
    },
  ),
];

// --- Seed Data: Task 2 (太湖东岸生态廊道 - done, v5, curved shoreline polygons) ---
const TASK2_ID = 't-2026-taihu-02';
const TASK2_BBOX: BBox = [120.382, 31.142, 120.398, 31.153];

const TASK2_SEED_POLYGONS: PolygonFeature[] = [
  makeSeedFeature(
    'poly-th-01',
    4,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.3824, 31.1426],
          [120.3872, 31.1426],
          [120.3881, 31.1458],
          [120.3874, 31.1492],
          [120.3886, 31.1524],
          [120.3824, 31.1524],
          [120.3824, 31.1426],
        ],
      ],
    },
    {
      confidence: 0.98,
      source: 'ai',
      version: 5,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-28T14:20:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-th-02',
    6,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.3874, 31.1426],
          [120.3908, 31.1428],
          [120.3914, 31.1470],
          [120.3909, 31.1523],
          [120.3888, 31.1523],
          [120.3877, 31.1492],
          [120.3884, 31.1458],
          [120.3874, 31.1426],
        ],
      ],
    },
    {
      confidence: 0.93,
      source: 'manual',
      version: 5,
      updatedInVersion: 4,
      modifiedBy: { id: 'u-reviewer-li', username: 'li_reviewer' },
      modifiedAt: '2026-11-29T16:10:00+08:00',
      reason: '复核湿地防护林曲折湖岸边界',
    },
  ),
  makeSeedFeature(
    'poly-th-03',
    3,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.3910, 31.1426],
          [120.3918, 31.1426],
          [120.3924, 31.1472],
          [120.3919, 31.1524],
          [120.3911, 31.1524],
          [120.3916, 31.1472],
          [120.3910, 31.1426],
        ],
      ],
    },
    {
      confidence: 0.90,
      source: 'ai',
      version: 5,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-28T14:20:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-th-04',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.3922, 31.1428],
          [120.3972, 31.1430],
          [120.3975, 31.1476],
          [120.3950, 31.1483],
          [120.3926, 31.1474],
          [120.3922, 31.1428],
        ],
      ],
    },
    {
      confidence: 0.92,
      source: 'ai',
      version: 5,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-28T14:20:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-th-05',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.3926, 31.1488],
          [120.3953, 31.1490],
          [120.3956, 31.1514],
          [120.3924, 31.1516],
          [120.3926, 31.1488],
        ],
      ],
    },
    {
      confidence: 0.94,
      source: 'manual',
      version: 5,
      updatedInVersion: 5,
      modifiedBy: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      modifiedAt: '2026-11-30T10:05:00+08:00',
      reason: '修正观景驿站建筑范围',
    },
  ),
  makeSeedFeature(
    'poly-th-06',
    5,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.3958, 31.1487],
          [120.3975, 31.1484],
          [120.3976, 31.1512],
          [120.3960, 31.1515],
          [120.3958, 31.1487],
        ],
      ],
    },
    {
      confidence: 0.81,
      source: 'ai',
      version: 5,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-28T14:20:00+08:00',
      reason: null,
    },
  ),
];

// --- Seed Data: Task 3 (德清莫干山麓农田核查 - reviewing, organic hillside parcels) ---
const TASK3_ID = 't-2026-deqing-03';
const TASK3_BBOX: BBox = [119.932, 30.534, 119.946, 30.543];

const TASK3_SEED_POLYGONS: PolygonFeature[] = [
  makeSeedFeature(
    'poly-dq-01',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [119.9326, 30.5346],
          [119.9390, 30.5349],
          [119.9396, 30.5378],
          [119.9372, 30.5390],
          [119.9328, 30.5384],
          [119.9326, 30.5346],
        ],
      ],
    },
    {
      confidence: 0.92,
      source: 'ai',
      version: 2,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-04T11:30:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-dq-02',
    6,
    {
      type: 'Polygon',
      coordinates: [
        [
          [119.9327, 30.5388],
          [119.9374, 30.5394],
          [119.9412, 30.5390],
          [119.9453, 30.5396],
          [119.9454, 30.5425],
          [119.9330, 30.5424],
          [119.9327, 30.5388],
        ],
      ],
    },
    {
      confidence: 0.95,
      source: 'ai',
      version: 2,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-04T11:30:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-dq-03',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [119.9401, 30.5352],
          [119.9434, 30.5356],
          [119.9437, 30.5381],
          [119.9404, 30.5379],
          [119.9401, 30.5352],
        ],
      ],
    },
    {
      confidence: 0.44,
      source: 'ai',
      version: 2,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-04T11:30:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-dq-04',
    4,
    {
      type: 'Polygon',
      coordinates: [
        [
          [119.9440, 30.5347],
          [119.9453, 30.5349],
          [119.9456, 30.5385],
          [119.9442, 30.5384],
          [119.9440, 30.5347],
        ],
      ],
    },
    {
      confidence: 0.89,
      source: 'ai',
      version: 2,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-04T11:30:00+08:00',
      reason: null,
    },
  ),
];

// --- Seed Data: Task 8 (西溪湿地北缘农林交错带 - reviewing & submitted, ready for reviewer audit) ---
const TASK8_ID = 't-2026-xixi-08';
const TASK8_BBOX: BBox = [120.049, 30.268, 120.064, 30.278];

const TASK8_SEED_POLYGONS: PolygonFeature[] = [
  makeSeedFeature(
    'poly-xx-01',
    4,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0502, 30.2692],
          [120.0544, 30.2696],
          [120.0568, 30.2718],
          [120.0548, 30.2738],
          [120.0510, 30.2726],
          [120.0498, 30.2708],
          [120.0502, 30.2692],
        ],
      ],
    },
    {
      confidence: 0.96,
      source: 'manual',
      version: 4,
      updatedInVersion: 3,
      modifiedBy: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      modifiedAt: '2026-12-06T13:12:00+08:00',
      reason: '修正湿地鱼塘北侧芦苇淹没区水体边界',
    },
  ),
  makeSeedFeature(
    'poly-xx-02',
    6,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0552, 30.2688],
          [120.0604, 30.2692],
          [120.0616, 30.2726],
          [120.0574, 30.2732],
          [120.0556, 30.2708],
          [120.0552, 30.2688],
        ],
      ],
    },
    {
      confidence: 0.93,
      source: 'ai',
      version: 4,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T09:40:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-xx-03',
    3,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0494, 30.2742],
          [120.0562, 30.2746],
          [120.0634, 30.2739],
          [120.0634, 30.2746],
          [120.0562, 30.2753],
          [120.0494, 30.2749],
          [120.0494, 30.2742],
        ],
      ],
    },
    {
      confidence: 0.91,
      source: 'ai',
      version: 4,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T09:40:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-xx-04',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0510, 30.2754],
          [120.0548, 30.2756],
          [120.0545, 30.2773],
          [120.0507, 30.2771],
          [120.0510, 30.2754],
        ],
      ],
    },
    {
      confidence: 0.94,
      source: 'manual',
      version: 4,
      updatedInVersion: 4,
      modifiedBy: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      modifiedAt: '2026-12-06T15:02:00+08:00',
      reason: '合并文二西路北侧相连科研楼屋顶轮廓',
    },
  ),
  makeSeedFeature(
    'poly-xx-05',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0558, 30.2754],
          [120.0618, 30.2750],
          [120.0628, 30.2773],
          [120.0562, 30.2775],
          [120.0558, 30.2754],
        ],
      ],
    },
    {
      confidence: 0.89,
      source: 'ai',
      version: 4,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T09:40:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-xx-06',
    5,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0608, 30.2718],
          [120.0631, 30.2720],
          [120.0632, 30.2735],
          [120.0610, 30.2734],
          [120.0608, 30.2718],
        ],
      ],
    },
    {
      confidence: 0.43,
      source: 'ai',
      version: 4,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T09:40:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-xx-07',
    1,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.0614, 30.2694],
          [120.0633, 30.2696],
          [120.0632, 30.2713],
          [120.0616, 30.2711],
          [120.0614, 30.2694],
        ],
      ],
    },
    {
      confidence: 0.76,
      source: 'ai',
      version: 4,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-12-05T09:40:00+08:00',
      reason: null,
    },
  ),
];

// --- Seed Data: Task 9 (钱塘江南岸农田水利基线调查 - done, v6, second final deliverable for Admin Archive) ---
const TASK9_ID = 't-2026-qiantang-09';
const TASK9_BBOX: BBox = [120.228, 30.184, 120.246, 30.197];

const TASK9_SEED_POLYGONS: PolygonFeature[] = [
  makeSeedFeature(
    'poly-qt-01',
    7,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.2292, 30.1956],
          [120.2368, 30.1958],
          [120.2374, 30.1912],
          [120.2296, 30.1908],
          [120.2292, 30.1956],
        ],
      ],
    },
    {
      confidence: 0.95,
      source: 'ai',
      version: 6,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-29T09:15:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-qt-02',
    4,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.2378, 30.1960],
          [120.2446, 30.1956],
          [120.2442, 30.1916],
          [120.2376, 30.1918],
          [120.2378, 30.1960],
        ],
      ],
    },
    {
      confidence: 0.92,
      source: 'manual',
      version: 6,
      updatedInVersion: 5,
      modifiedBy: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      modifiedAt: '2026-12-02T14:25:00+08:00',
      reason: '修正灌溉干渠与蓄水池东侧护坡水体边界',
    },
  ),
  makeSeedFeature(
    'poly-qt-03',
    3,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.2290, 30.1905],
          [120.2448, 30.1910],
          [120.2448, 30.1899],
          [120.2290, 30.1894],
          [120.2290, 30.1905],
        ],
      ],
    },
    {
      confidence: 0.91,
      source: 'ai',
      version: 6,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-29T09:15:00+08:00',
      reason: null,
    },
  ),
  makeSeedFeature(
    'poly-qt-04',
    2,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.2304, 30.1890],
          [120.2356, 30.1892],
          [120.2358, 30.1856],
          [120.2302, 30.1854],
          [120.2304, 30.1890],
        ],
      ],
    },
    {
      confidence: 0.94,
      source: 'manual',
      version: 6,
      updatedInVersion: 6,
      modifiedBy: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      modifiedAt: '2026-12-03T10:12:00+08:00',
      reason: '补绘新建农机管理站与泵房连片屋顶轮廓',
    },
  ),
  makeSeedFeature(
    'poly-qt-05',
    6,
    {
      type: 'Polygon',
      coordinates: [
        [
          [120.2366, 30.1892],
          [120.2442, 30.1894],
          [120.2440, 30.1852],
          [120.2364, 30.1854],
          [120.2366, 30.1892],
        ],
      ],
    },
    {
      confidence: 0.89,
      source: 'ai',
      version: 6,
      updatedInVersion: 1,
      modifiedBy: null,
      modifiedAt: '2026-11-29T09:15:00+08:00',
      reason: null,
    },
  ),
];

const INITIAL_TASKS: Task[] = [
  {
    id: TASK8_ID,
    name: '西溪湿地北缘农林交错带 2026Q4 核查',
    description:
      '针对西溪湿地北侧水系、科研园区及农林交错带开展低空无人机地表覆盖复核，调查员已完成鱼塘与建筑轮廓修正并提交审核。',
    assignee: '王明远',
    deadline: '2026-12-16',
    status: 'reviewing',
    owner: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
    current_version: 4,
    image_count: 2,
    bbox: TASK8_BBOX,
    last_review: {
      action: 'submit',
      comment: '已完成湿地水体边界与文二西路北侧科研楼轮廓人工修正，其余地块已自检，请审核员终审。',
      by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      at: '2026-12-06T15:30:00+08:00',
    },
    created_at: '2026-12-05T08:40:00+08:00',
    updated_at: '2026-12-06T15:30:00+08:00',
  },
  {
    id: TASK1_ID,
    name: '余杭良渚城乡结合部 2026Q4 地表调查',
    description:
      '针对良渚街道大雄山至良渚大道片区低空无人机正射影像开展 7 类地表覆盖分割与人工复核，重点核查 G104 沿线构筑物、白鹭郡北街区与山麓林缘边界。',
    assignee: '王明远',
    deadline: '2026-12-20',
    status: 'reviewing',
    owner: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
    current_version: 3,
    image_count: 2,
    bbox: TASK1_BBOX,
    last_review: {
      action: 'reject',
      comment: '良渚大道北侧（置信度 0.41）疑似加油站顶棚被误判为裸地，请复核修正后重新提交。',
      by: { id: 'u-reviewer-li', username: 'li_reviewer' },
      at: '2026-12-06T11:05:00+08:00',
    },
    created_at: '2026-12-04T09:15:00+08:00',
    updated_at: '2026-12-06T11:05:00+08:00',
  },
  {
    id: TASK2_ID,
    name: '太湖东岸生态廊道秋季复核',
    description: '太湖东岸湿地缓冲带水体、林地与建设用地年度变化核查，已通过终审锁定成果。',
    assignee: '王明远',
    deadline: '2026-12-10',
    status: 'done',
    owner: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
    current_version: 5,
    image_count: 3,
    bbox: TASK2_BBOX,
    last_review: {
      action: 'approve',
      comment: '边界精度满足 1:2000 调查要求，面积统计无异常，同意归档。',
      by: { id: 'u-reviewer-li', username: 'li_reviewer' },
      at: '2026-12-01T17:40:00+08:00',
    },
    created_at: '2026-11-26T10:00:00+08:00',
    updated_at: '2026-12-01T17:40:00+08:00',
  },
  {
    id: TASK9_ID,
    name: '钱塘江南岸高标准农田水利基线调查',
    description:
      '对钱塘江南岸连片耕地、灌溉水系及农机配套设施开展高精度地表覆盖调查与人工核验，已终审归档入库。',
    assignee: '张浩然',
    deadline: '2026-12-08',
    status: 'done',
    owner: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
    current_version: 6,
    image_count: 2,
    bbox: TASK9_BBOX,
    last_review: {
      action: 'approve',
      comment: '灌溉渠与新建泵房修正准确，7 类面积统计与实地核查一致，批准终审归档。',
      by: { id: 'u-reviewer-li', username: 'li_reviewer' },
      at: '2026-12-03T16:45:00+08:00',
    },
    created_at: '2026-11-28T09:20:00+08:00',
    updated_at: '2026-12-03T16:45:00+08:00',
  },
  {
    id: TASK3_ID,
    name: '德清莫干山麓耕地非粮化专项核查',
    description: '丘陵农田与林缘过渡带遥感解译复核（张浩然负责）。',
    assignee: '张浩然',
    deadline: '2026-12-25',
    status: 'reviewing',
    owner: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
    current_version: 2,
    image_count: 1,
    bbox: TASK3_BBOX,
    last_review: {
      action: 'submit',
      comment: '已完成林地与水塘初步检查，请审核员复审。',
      by: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      at: '2026-12-06T14:20:00+08:00',
    },
    created_at: '2026-12-03T13:45:00+08:00',
    updated_at: '2026-12-06T14:20:00+08:00',
  },
  {
    id: 't-2026-xiaoshan-04',
    name: '萧山空港新城二期工地动态监测',
    description: '高分辨率 0.15m 无人机正射影像已上传，正在执行 ConvNeXt-B + UPerNet 切片分割推理。',
    assignee: '王明远',
    deadline: '2026-12-28',
    status: 'inferring',
    owner: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
    current_version: 0,
    image_count: 4,
    bbox: [120.415, 30.224, 120.435, 30.238],
    last_review: null,
    created_at: '2026-12-06T13:10:00+08:00',
    updated_at: '2026-12-06T16:45:00+08:00',
  },
  {
    id: 't-2026-anji-05',
    name: '安吉竹海流域水土保持基线建库',
    description: '已完成 3 景 GeoTIFF 影像导入与坐标系检查（EPSG:32650），待启动 AI 自动分割。',
    assignee: '王明远',
    deadline: '2027-01-08',
    status: 'uploading',
    owner: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
    current_version: 0,
    image_count: 3,
    bbox: [119.658, 30.592, 119.675, 30.606],
    last_review: null,
    created_at: '2026-12-05T16:20:00+08:00',
    updated_at: '2026-12-06T09:50:00+08:00',
  },
  {
    id: 't-2026-linan-06',
    name: '临安天目溪防洪堤岸冬季巡检',
    description: '上次推理因切片 #17 显存溢出中断，待切换配置后重新触发分析。',
    assignee: '陈志强',
    deadline: '2026-12-18',
    status: 'failed',
    owner: { id: 'u-admin-001', username: 'admin' },
    current_version: 0,
    image_count: 2,
    bbox: [119.442, 30.231, 119.458, 30.244],
    last_review: null,
    created_at: '2026-12-02T11:00:00+08:00',
    updated_at: '2026-12-05T20:15:00+08:00',
  },
  {
    id: 't-2026-fuyang-07',
    name: '富阳东洲岛农业园区 2027 基期筹备',
    description: '新建调查容器，等待外业飞手回传正射 DOM 影像数据。',
    assignee: '王明远',
    deadline: '2027-01-20',
    status: 'pending',
    owner: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
    current_version: 0,
    image_count: 0,
    bbox: null,
    last_review: null,
    created_at: '2026-12-06T16:00:00+08:00',
    updated_at: '2026-12-06T16:00:00+08:00',
  },
];

const INITIAL_IMAGES: Record<string, ImageItem[]> = {
  [TASK1_ID]: [
    {
      id: 'img-yh-01',
      task_id: TASK1_ID,
      filename: 'yuhang_liangzhu_dom_20261204_west.tif',
      size_bytes: 148291584,
      width: 6144,
      height: 4608,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [120.0082, 30.3668, 120.0167, 30.3792],
      patches_count: 24,
      captured_at: '2026-12-04T10:35:00+08:00',
      preview_url: '/api/v1/images/img-yh-01/preview',
      created_at: '2026-12-04T14:20:00+08:00',
    },
    {
      id: 'img-yh-02',
      task_id: TASK1_ID,
      filename: 'yuhang_liangzhu_dom_20261204_east.tif',
      size_bytes: 136124928,
      width: 6144,
      height: 4608,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [120.0167, 30.3668, 120.0252, 30.3792],
      patches_count: 24,
      captured_at: '2026-12-04T10:52:00+08:00',
      preview_url: '/api/v1/images/img-yh-02/preview',
      created_at: '2026-12-04T14:24:00+08:00',
    },
  ],
  [TASK2_ID]: [
    {
      id: 'img-th-01',
      task_id: TASK2_ID,
      filename: 'taihu_east_corridor_20261126.tif',
      size_bytes: 172400128,
      width: 6144,
      height: 4096,
      crs: 'EPSG:32651',
      resolution_m: 0.2,
      bbox: TASK2_BBOX,
      patches_count: 24,
      captured_at: '2026-11-26T09:15:00+08:00',
      preview_url: '/api/v1/images/img-th-01/preview',
      created_at: '2026-11-26T11:30:00+08:00',
    },
  ],
  [TASK3_ID]: [
    {
      id: 'img-dq-01',
      task_id: TASK3_ID,
      filename: 'deqing_mogan_farmland_20261203.tif',
      size_bytes: 112048128,
      width: 4096,
      height: 3072,
      crs: 'EPSG:32650',
      resolution_m: 0.18,
      bbox: TASK3_BBOX,
      patches_count: 12,
      captured_at: '2026-12-03T11:10:00+08:00',
      preview_url: '/api/v1/images/img-dq-01/preview',
      created_at: '2026-12-03T14:05:00+08:00',
    },
  ],
  [TASK8_ID]: [
    {
      id: 'img-xx-01',
      task_id: TASK8_ID,
      filename: 'xixi_north_wetland_20261205.tif',
      size_bytes: 158420992,
      width: 6144,
      height: 4096,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: TASK8_BBOX,
      patches_count: 24,
      captured_at: '2026-12-05T09:10:00+08:00',
      preview_url: '/api/v1/images/img-xx-01/preview',
      created_at: '2026-12-05T09:35:00+08:00',
    },
  ],
  [TASK9_ID]: [
    {
      id: 'img-qt-01',
      task_id: TASK9_ID,
      filename: 'qiantang_south_farmland_west.tif',
      size_bytes: 146821120,
      width: 6144,
      height: 4096,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [120.228, 30.184, 120.237, 30.197],
      patches_count: 24,
      captured_at: '2026-11-28T10:20:00+08:00',
      preview_url: '/api/v1/images/img-qt-01/preview',
      created_at: '2026-11-28T14:10:00+08:00',
    },
    {
      id: 'img-qt-02',
      task_id: TASK9_ID,
      filename: 'qiantang_south_farmland_east.tif',
      size_bytes: 151290880,
      width: 6144,
      height: 4096,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [120.237, 30.184, 120.246, 30.197],
      patches_count: 24,
      captured_at: '2026-11-28T10:32:00+08:00',
      preview_url: '/api/v1/images/img-qt-02/preview',
      created_at: '2026-11-28T14:16:00+08:00',
    },
  ],
  't-2026-xiaoshan-04': [
    {
      id: 'img-xs-01',
      task_id: 't-2026-xiaoshan-04',
      filename: 'xiaoshan_airport_phase2_nw.tif',
      size_bytes: 142810112,
      width: 4096,
      height: 3072,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [120.415, 30.231, 120.425, 30.238],
      patches_count: 12,
      captured_at: '2026-12-06T10:15:00+08:00',
      preview_url: '/api/v1/images/img-xs-01/preview',
      created_at: '2026-12-06T13:18:00+08:00',
    },
    {
      id: 'img-xs-02',
      task_id: 't-2026-xiaoshan-04',
      filename: 'xiaoshan_airport_phase2_ne.tif',
      size_bytes: 138604544,
      width: 4096,
      height: 3072,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [120.425, 30.231, 120.435, 30.238],
      patches_count: 12,
      captured_at: '2026-12-06T10:21:00+08:00',
      preview_url: '/api/v1/images/img-xs-02/preview',
      created_at: '2026-12-06T13:20:00+08:00',
    },
  ],
  't-2026-anji-05': [
    {
      id: 'img-aj-01',
      task_id: 't-2026-anji-05',
      filename: 'anji_bamboo_watershed_01.tif',
      size_bytes: 126509056,
      width: 4096,
      height: 3072,
      crs: 'EPSG:32650',
      resolution_m: 0.18,
      bbox: [119.658, 30.592, 119.666, 30.606],
      patches_count: 12,
      captured_at: '2026-12-05T11:05:00+08:00',
      preview_url: '/api/v1/images/img-aj-01/preview',
      created_at: '2026-12-05T16:30:00+08:00',
    },
    {
      id: 'img-aj-02',
      task_id: 't-2026-anji-05',
      filename: 'anji_bamboo_watershed_02.tif',
      size_bytes: 131912704,
      width: 4096,
      height: 3072,
      crs: 'EPSG:32650',
      resolution_m: 0.18,
      bbox: [119.666, 30.592, 119.675, 30.606],
      patches_count: 12,
      captured_at: '2026-12-05T11:12:00+08:00',
      preview_url: '/api/v1/images/img-aj-02/preview',
      created_at: '2026-12-05T16:34:00+08:00',
    },
  ],
  't-2026-linan-06': [
    {
      id: 'img-la-01',
      task_id: 't-2026-linan-06',
      filename: 'linan_tianmuxi_levee_west.tif',
      size_bytes: 164920320,
      width: 6144,
      height: 4096,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [119.442, 30.231, 119.450, 30.244],
      patches_count: 24,
      captured_at: '2026-12-02T10:00:00+08:00',
      preview_url: '/api/v1/images/img-la-01/preview',
      created_at: '2026-12-02T11:20:00+08:00',
    },
    {
      id: 'img-la-02',
      task_id: 't-2026-linan-06',
      filename: 'linan_tianmuxi_levee_east.tif',
      size_bytes: 158101504,
      width: 6144,
      height: 4096,
      crs: 'EPSG:32650',
      resolution_m: 0.15,
      bbox: [119.450, 30.231, 119.458, 30.244],
      patches_count: 24,
      captured_at: '2026-12-02T10:09:00+08:00',
      preview_url: '/api/v1/images/img-la-02/preview',
      created_at: '2026-12-02T11:24:00+08:00',
    },
  ],
};

const INITIAL_VERSIONS: Record<string, Version[]> = {
  [TASK1_ID]: [
    {
      version: 3,
      change_type: 'reject',
      change_log: '主干道东侧（置信度 0.41）疑似加油站顶棚被误判为裸地，请复核修正后重新提交。',
      changed_by: { id: 'u-reviewer-li', username: 'li_reviewer' },
      changed_at: '2026-12-06T11:05:00+08:00',
      polygon_count: TASK1_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 3,
      change_type: 'update',
      change_log: '人工复核配电房边界',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-12-06T09:18:00+08:00',
      polygon_count: TASK1_SEED_POLYGONS.length,
      affected_ids: ['poly-yh-11'],
    },
    {
      version: 2,
      change_type: 'update',
      change_log: '补正厂房东侧新建雨棚轮廓',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-12-05T15:24:00+08:00',
      polygon_count: TASK1_SEED_POLYGONS.length,
      affected_ids: ['poly-yh-09'],
    },
    {
      version: 1,
      change_type: 'ai_infer',
      change_log: 'ConvNeXt-B + UPerNet (LoveDA 7类) 推理完成并批量入库',
      changed_by: null,
      changed_at: '2026-12-05T10:12:00+08:00',
      polygon_count: TASK1_SEED_POLYGONS.length,
      affected_ids: [],
    },
  ],
  [TASK2_ID]: [
    {
      version: 5,
      change_type: 'approve',
      change_log: '边界精度满足 1:2000 调查要求，面积统计无异常，同意归档。',
      changed_by: { id: 'u-reviewer-li', username: 'li_reviewer' },
      changed_at: '2026-12-01T17:40:00+08:00',
      polygon_count: TASK2_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 5,
      change_type: 'submit',
      change_log: '已完成湿地观景驿站与岸线轮廓人工修正，提交终审。',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-12-01T11:20:00+08:00',
      polygon_count: TASK2_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 5,
      change_type: 'update',
      change_log: '修正观景驿站建筑范围',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-11-30T10:05:00+08:00',
      polygon_count: TASK2_SEED_POLYGONS.length,
      affected_ids: ['poly-th-05'],
    },
    {
      version: 1,
      change_type: 'ai_infer',
      change_log: 'AI 自动分割入库',
      changed_by: null,
      changed_at: '2026-11-28T14:20:00+08:00',
      polygon_count: TASK2_SEED_POLYGONS.length,
      affected_ids: [],
    },
  ],
  [TASK9_ID]: [
    {
      version: 6,
      change_type: 'approve',
      change_log: '灌溉渠与新建泵房修正准确，7 类面积统计与实地核查一致，批准终审归档。',
      changed_by: { id: 'u-reviewer-li', username: 'li_reviewer' },
      changed_at: '2026-12-03T16:45:00+08:00',
      polygon_count: TASK9_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 6,
      change_type: 'submit',
      change_log: '已完成泵房屋顶与灌溉干渠边界校核，申请终审归档。',
      changed_by: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      changed_at: '2026-12-03T11:05:00+08:00',
      polygon_count: TASK9_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 6,
      change_type: 'update',
      change_log: '补绘新建农机管理站与泵房连片屋顶轮廓',
      changed_by: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      changed_at: '2026-12-03T10:12:00+08:00',
      polygon_count: TASK9_SEED_POLYGONS.length,
      affected_ids: ['poly-qt-04'],
    },
    {
      version: 5,
      change_type: 'update',
      change_log: '修正灌溉干渠与蓄水池东侧护坡水体边界',
      changed_by: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      changed_at: '2026-12-02T14:25:00+08:00',
      polygon_count: TASK9_SEED_POLYGONS.length,
      affected_ids: ['poly-qt-02'],
    },
    {
      version: 1,
      change_type: 'ai_infer',
      change_log: 'ConvNeXt-B + UPerNet (LoveDA 7类) 推理完成并批量入库',
      changed_by: null,
      changed_at: '2026-11-29T09:15:00+08:00',
      polygon_count: TASK9_SEED_POLYGONS.length,
      affected_ids: [],
    },
  ],
  [TASK3_ID]: [
    {
      version: 2,
      change_type: 'submit',
      change_log: '已完成林地与水塘初步检查，请审核员复审。',
      changed_by: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      changed_at: '2026-12-06T14:20:00+08:00',
      polygon_count: TASK3_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 2,
      change_type: 'update',
      change_log: '微调莫干山麓北侧农田与灌木林缘交界线',
      changed_by: { id: 'u-surveyor-zhang', username: 'zhang_surveyor' },
      changed_at: '2026-12-06T13:48:00+08:00',
      polygon_count: TASK3_SEED_POLYGONS.length,
      affected_ids: [TASK3_SEED_POLYGONS[0]?.id ?? 'poly-dq-01'],
    },
    {
      version: 1,
      change_type: 'ai_infer',
      change_log: 'AI 自动分割入库',
      changed_by: null,
      changed_at: '2026-12-04T11:30:00+08:00',
      polygon_count: TASK3_SEED_POLYGONS.length,
      affected_ids: [],
    },
  ],
  [TASK8_ID]: [
    {
      version: 4,
      change_type: 'submit',
      change_log: '已完成湿地水体边界与文二西路北侧科研楼轮廓人工修正，其余地块已自检，请审核员终审。',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-12-06T15:30:00+08:00',
      polygon_count: TASK8_SEED_POLYGONS.length,
      affected_ids: [],
    },
    {
      version: 4,
      change_type: 'update',
      change_log: '合并文二西路北侧相连科研楼屋顶轮廓',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-12-06T15:02:00+08:00',
      polygon_count: TASK8_SEED_POLYGONS.length,
      affected_ids: ['poly-xx-04'],
    },
    {
      version: 3,
      change_type: 'update',
      change_log: '修正湿地鱼塘北侧芦苇淹没区水体边界',
      changed_by: { id: 'u-surveyor-wang', username: 'wang_surveyor' },
      changed_at: '2026-12-06T13:12:00+08:00',
      polygon_count: TASK8_SEED_POLYGONS.length,
      affected_ids: ['poly-xx-01'],
    },
    {
      version: 1,
      change_type: 'ai_infer',
      change_log: 'ConvNeXt-B + UPerNet (LoveDA 7类) 推理完成并批量入库',
      changed_by: null,
      changed_at: '2026-12-05T09:40:00+08:00',
      polygon_count: TASK8_SEED_POLYGONS.length,
      affected_ids: [],
    },
  ],
};

// Deep clone helpers
function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

class MockDatabase {
  tasks: Task[] = clone(INITIAL_TASKS);
  images: Record<string, ImageItem[]> = clone(INITIAL_IMAGES);
  polygons: Record<string, PolygonFeature[]> = {
    [TASK1_ID]: clone(TASK1_SEED_POLYGONS),
    [TASK2_ID]: clone(TASK2_SEED_POLYGONS),
    [TASK3_ID]: clone(TASK3_SEED_POLYGONS),
    [TASK8_ID]: clone(TASK8_SEED_POLYGONS),
    [TASK9_ID]: clone(TASK9_SEED_POLYGONS),
  };
  versions: Record<string, Version[]> = clone(INITIAL_VERSIONS);
  previewCache: Record<string, string> = {};
  userUploadedPreviews: Set<string> = new Set();
  inferenceJobs: Record<
    string,
    {
      model: string;
      tta: boolean;
      imageIds: string[];
      startedAtMs: number;
      durationMs: number;
      progress: Progress;
    }
  > = {};

  private delay(ms = 110): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private assertTaskVisible(taskId: string, user: User): Task {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      throw new ApiError(404, {
        code: 'NOT_FOUND',
        message: '调查任务不存在或无访问权限',
        details: null,
      });
    }
    if (user.role === 'surveyor' && task.owner.id !== user.id) {
      // 契约 §1.5：无权限查看的资源也返回 404 避免泄露
      throw new ApiError(404, {
        code: 'NOT_FOUND',
        message: '调查任务不存在或无访问权限',
        details: null,
      });
    }
    return task;
  }

  async listTasks(params: TaskListParams, user: User): Promise<PaginatedResponse<Task>> {
    await this.delay(90);
    const page = params.page ?? 1;
    const pageSize = Math.min(100, params.page_size ?? 20);

    let list = this.tasks.filter((t) =>
      user.role === 'surveyor' ? t.owner.id === user.id : true,
    );

    if (params.mine) {
      list = list.filter((t) => t.owner.id === user.id);
    }

    if (params.status && params.status.length > 0) {
      const set = new Set(params.status);
      list = list.filter((t) => set.has(t.status));
    }

    if (params.keyword && params.keyword.trim().length > 0) {
      const kw = params.keyword.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(kw) ||
          (t.description ?? '').toLowerCase().includes(kw) ||
          (t.assignee ?? '').toLowerCase().includes(kw),
      );
    }

    const sort = params.sort ?? 'created_at_desc';
    list = [...list].sort((a, b) => {
      if (sort === 'deadline_asc') {
        const da = a.deadline ?? '9999-12-31';
        const db = b.deadline ?? '9999-12-31';
        return da.localeCompare(db);
      }
      return b.created_at.localeCompare(a.created_at);
    });

    const total = list.length;
    const start = (page - 1) * pageSize;
    const items = clone(list.slice(start, start + pageSize));
    return { items, total, page, page_size: pageSize };
  }

  async getTask(taskId: string, user: User): Promise<Task> {
    await this.delay(70);
    return clone(this.assertTaskVisible(taskId, user));
  }

  async createTask(payload: CreateTaskRequest, user: User): Promise<Task> {
    await this.delay(140);
    const trimmedName = (payload.name ?? '').trim();
    if (!trimmedName) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '任务名称不能为空',
        details: [{ field: 'name', message: '任务名称不能为空' }],
      });
    }
    if (trimmedName.length > 50) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '任务名称不能超过 50 个字符',
        details: [{ field: 'name', message: '任务名称不能超过 50 个字符' }],
      });
    }
    if (payload.description && payload.description.length > 500) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '任务描述不能超过 500 个字符',
        details: [{ field: 'description', message: '任务描述不能超过 500 个字符' }],
      });
    }

    const duplicated = this.tasks.some(
      (t) => t.name.trim().toLowerCase() === trimmedName.toLowerCase(),
    );
    if (duplicated) {
      throw new ApiError(409, {
        code: 'TASK_NAME_DUPLICATED',
        message: '任务名已存在',
        details: null,
      });
    }

    const ts = nowIso();
    const newTask: Task = {
      id: makeUuid('t'),
      name: trimmedName,
      description: payload.description?.trim() ? payload.description.trim() : null,
      assignee: payload.assignee?.trim() ? payload.assignee.trim() : null,
      deadline: payload.deadline?.trim() ? payload.deadline.trim() : null,
      status: 'pending',
      owner: { id: user.id, username: user.username },
      current_version: 0,
      image_count: 0,
      bbox: null,
      last_review: null,
      created_at: ts,
      updated_at: ts,
    };

    this.tasks.unshift(newTask);
    this.images[newTask.id] = [];
    this.polygons[newTask.id] = [];
    this.versions[newTask.id] = [];
    return clone(newTask);
  }

  async updateTask(taskId: string, payload: UpdateTaskRequest, user: User): Promise<Task> {
    await this.delay(100);
    const task = this.assertTaskVisible(taskId, user);
    if (task.status === 'done') {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '已完成任务不允许修改基本信息',
        details: null,
      });
    }
    if (user.role === 'surveyor' && task.owner.id !== user.id) {
      throw new ApiError(403, { code: 'FORBIDDEN', message: '无权限修改该任务', details: null });
    }
    if (payload.name !== undefined) {
      const trimmed = payload.name.trim();
      if (!trimmed || trimmed.length > 50) {
        throw new ApiError(422, {
          code: 'VALIDATION_ERROR',
          message: '任务名称长度需为 1–50 个字符',
          details: null,
        });
      }
      const dup = this.tasks.some(
        (t) => t.id !== task.id && t.name.toLowerCase() === trimmed.toLowerCase(),
      );
      if (dup) {
        throw new ApiError(409, {
          code: 'TASK_NAME_DUPLICATED',
          message: '任务名已存在',
          details: null,
        });
      }
      task.name = trimmed;
    }
    if (payload.description !== undefined) {
      if (payload.description && payload.description.length > 500) {
        throw new ApiError(422, {
          code: 'VALIDATION_ERROR',
          message: '任务描述不能超过 500 个字符',
          details: null,
        });
      }
      task.description = payload.description || null;
    }
    if (payload.assignee !== undefined) {
      task.assignee = payload.assignee || null;
    }
    if (payload.deadline !== undefined) {
      task.deadline = payload.deadline || null;
    }
    task.updated_at = nowIso();
    return clone(task);
  }

  async deleteTask(taskId: string, user: User): Promise<void> {
    await this.delay(120);
    const task = this.assertTaskVisible(taskId, user);
    if (task.status === 'inferring') {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '分析中的任务不允许删除，请先取消推理',
        details: null,
      });
    }
    if (!canDeleteTask(task, user)) {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '只有任务负责人或管理员可以删除任务',
        details: null,
      });
    }
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
    delete this.images[taskId];
    delete this.polygons[taskId];
    delete this.versions[taskId];
  }

  async listImages(taskId: string, user: User): Promise<{ items: ImageItem[] }> {
    await this.delay(60);
    this.assertTaskVisible(taskId, user);
    return { items: clone(this.images[taskId] ?? []) };
  }

  async getImagePreviewDataUrl(imageId: string, taskId: string): Promise<string> {
    if (this.previewCache[imageId]) {
      return this.previewCache[imageId];
    }
    const task = this.tasks.find((t) => t.id === taskId);
    const img = (this.images[taskId] ?? []).find((i) => i.id === imageId);
    const bbox = img?.bbox ?? task?.bbox;
    if (!bbox) return '';
    const seedFeatures =
      taskId === TASK1_ID
        ? TASK1_SEED_POLYGONS
        : taskId === TASK2_ID
          ? TASK2_SEED_POLYGONS
          : this.polygons[taskId] ?? [];
    const dataUrl = generateSyntheticOrthoPreview(bbox, seedFeatures, imageId);
    this.previewCache[imageId] = dataUrl;
    return dataUrl;
  }

  async listPolygons(
    taskId: string,
    user: User,
    opts?: { bbox?: BBox; class_ids?: ClassId[] },
  ): Promise<PolygonCollection> {
    await this.delay(85);
    const task = this.assertTaskVisible(taskId, user);
    if (!canViewTaskPolygons(task)) {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '当前任务尚未完成 AI 分割，暂无多边形数据',
        details: null,
      });
    }
    let features = clone(this.polygons[taskId] ?? []);
    if (opts?.class_ids && opts.class_ids.length > 0) {
      const allowed = new Set(opts.class_ids);
      features = features.filter((f) => allowed.has(f.properties.class_id));
    }
    if (opts?.bbox) {
      features = features.filter((f) => geometryIntersectsBBox(f.geometry, opts.bbox!));
    }
    return {
      type: 'FeatureCollection',
      task_id: task.id,
      version: task.current_version,
      features,
    };
  }

  async createPolygon(
    taskId: string,
    payload: CreatePolygonRequest,
    user: User,
  ): Promise<PolygonWriteResponse> {
    await this.delay(130);
    const task = this.assertTaskVisible(taskId, user);
    if (!canEditTaskPolygons(task, user)) {
      throw new ApiError(task.status !== 'reviewing' ? 409 : 403, {
        code: task.status !== 'reviewing' ? 'TASK_STATE_INVALID' : 'FORBIDDEN',
        message:
          task.status !== 'reviewing'
            ? '当前任务状态不允许编辑多边形'
            : '无权限编辑该任务的多边形',
        details: null,
      });
    }
    if (payload.base_version !== task.current_version) {
      throw new ApiError(409, {
        code: 'VERSION_CONFLICT',
        message: `数据已被他人修改（本地基准 v${payload.base_version}，最新为 v${task.current_version}），请刷新`,
        details: null,
      });
    }
    if (!ALL_CLASS_IDS.includes(payload.class_id)) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: 'class_id 必须为 1..7 之间的有效类别',
        details: null,
      });
    }
    const geoCheck = validatePolygonGeometry(payload.geometry);
    if (!geoCheck.valid) {
      throw new ApiError(422, {
        code: 'GEOMETRY_INVALID',
        message: geoCheck.reason ?? '几何非法',
        details: null,
      });
    }

    const nextVersion = task.current_version + 1;
    const ts = nowIso();
    const polyId = makeUuid('poly');
    const { area_m2, area_mu } = toAreaPair(mockBackendDemoAreaM2(payload.geometry));

    const feature: PolygonFeature = {
      type: 'Feature',
      id: polyId,
      geometry: clone(payload.geometry),
      properties: {
        id: polyId,
        class_id: payload.class_id,
        confidence: null,
        source: 'manual',
        area_m2,
        area_mu,
        version: nextVersion,
        updated_in_version: nextVersion,
        modified_by: { id: user.id, username: user.username },
        modified_at: ts,
        reason: payload.reason?.trim() ? payload.reason.trim().slice(0, 200) : null,
      },
    };

    const list = this.polygons[taskId] ?? [];
    list.push(feature);
    list.forEach((f) => {
      f.properties.version = nextVersion;
    });
    this.polygons[taskId] = list;
    task.current_version = nextVersion;
    task.updated_at = ts;

    this.versions[taskId] = [
      {
        version: nextVersion,
        change_type: 'create',
        change_log: feature.properties.reason ?? '新增多边形',
        changed_by: { id: user.id, username: user.username },
        changed_at: ts,
        polygon_count: list.length,
        affected_ids: [polyId],
      },
      ...(this.versions[taskId] ?? []),
    ];

    return {
      version: nextVersion,
      feature: clone(feature),
      affected_ids: [polyId],
    };
  }

  async updatePolygon(
    polygonId: string,
    payload: UpdatePolygonRequest,
    user: User,
  ): Promise<PolygonWriteResponse> {
    await this.delay(130);
    let targetTaskId: string | null = null;
    let targetIndex = -1;

    for (const [tid, list] of Object.entries(this.polygons)) {
      const idx = list.findIndex((f) => f.id === polygonId);
      if (idx !== -1) {
        targetTaskId = tid;
        targetIndex = idx;
        break;
      }
    }

    if (!targetTaskId || targetIndex === -1) {
      throw new ApiError(404, {
        code: 'NOT_FOUND',
        message: '多边形不存在或已被删除',
        details: null,
      });
    }

    const task = this.assertTaskVisible(targetTaskId, user);
    if (!canEditTaskPolygons(task, user)) {
      throw new ApiError(task.status !== 'reviewing' ? 409 : 403, {
        code: task.status !== 'reviewing' ? 'TASK_STATE_INVALID' : 'FORBIDDEN',
        message:
          task.status !== 'reviewing'
            ? '当前任务状态不允许编辑多边形'
            : '无权限编辑该多边形',
        details: null,
      });
    }
    if (payload.base_version !== task.current_version) {
      throw new ApiError(409, {
        code: 'VERSION_CONFLICT',
        message: `数据已被他人修改（本地基准 v${payload.base_version}，最新为 v${task.current_version}），请刷新`,
        details: null,
      });
    }
    if (payload.class_id === undefined && payload.geometry === undefined) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: 'class_id 和 geometry 至少需提供一项',
        details: null,
      });
    }
    if (payload.class_id !== undefined && !ALL_CLASS_IDS.includes(payload.class_id)) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: 'class_id 必须为 1..7 之间的有效类别',
        details: null,
      });
    }
    if (payload.geometry !== undefined) {
      const geoCheck = validatePolygonGeometry(payload.geometry);
      if (!geoCheck.valid) {
        throw new ApiError(422, {
          code: 'GEOMETRY_INVALID',
          message: geoCheck.reason ?? '几何非法',
          details: null,
        });
      }
    }

    const list = this.polygons[targetTaskId];
    const existing = list[targetIndex];
    const nextVersion = task.current_version + 1;
    const ts = nowIso();
    const nextGeom = payload.geometry ? clone(payload.geometry) : existing.geometry;
    const { area_m2, area_mu } = payload.geometry
      ? toAreaPair(mockBackendDemoAreaM2(nextGeom))
      : { area_m2: existing.properties.area_m2, area_mu: existing.properties.area_mu };

    // 契约 §4.5 #22：修改后 source 变为 manual，confidence 保留原值，id 保持不变
    const updated: PolygonFeature = {
      type: 'Feature',
      id: existing.id,
      geometry: nextGeom,
      properties: {
        ...existing.properties,
        class_id: payload.class_id ?? existing.properties.class_id,
        source: 'manual',
        area_m2,
        area_mu,
        version: nextVersion,
        updated_in_version: nextVersion,
        modified_by: { id: user.id, username: user.username },
        modified_at: ts,
        reason:
          payload.reason !== undefined
            ? payload.reason?.trim() || null
            : existing.properties.reason,
      },
    };

    list[targetIndex] = updated;
    list.forEach((f) => {
      f.properties.version = nextVersion;
    });
    task.current_version = nextVersion;
    task.updated_at = ts;

    this.versions[targetTaskId] = [
      {
        version: nextVersion,
        change_type: 'update',
        change_log:
          updated.properties.reason ??
          (payload.class_id !== undefined && payload.geometry === undefined
            ? '修正地表类别'
            : '调整多边形几何'),
        changed_by: { id: user.id, username: user.username },
        changed_at: ts,
        polygon_count: list.length,
        affected_ids: [existing.id],
      },
      ...(this.versions[targetTaskId] ?? []),
    ];

    return {
      version: nextVersion,
      feature: clone(updated),
      affected_ids: [existing.id],
    };
  }

  async deletePolygon(
    polygonId: string,
    baseVersion: number,
    reason: string | null,
    user: User,
  ): Promise<PolygonDeleteResponse> {
    await this.delay(120);
    let targetTaskId: string | null = null;
    let targetIndex = -1;

    for (const [tid, list] of Object.entries(this.polygons)) {
      const idx = list.findIndex((f) => f.id === polygonId);
      if (idx !== -1) {
        targetTaskId = tid;
        targetIndex = idx;
        break;
      }
    }

    if (!targetTaskId || targetIndex === -1) {
      throw new ApiError(404, {
        code: 'NOT_FOUND',
        message: '多边形不存在或已被删除',
        details: null,
      });
    }

    const task = this.assertTaskVisible(targetTaskId, user);
    if (!canEditTaskPolygons(task, user)) {
      throw new ApiError(task.status !== 'reviewing' ? 409 : 403, {
        code: task.status !== 'reviewing' ? 'TASK_STATE_INVALID' : 'FORBIDDEN',
        message:
          task.status !== 'reviewing'
            ? '当前任务状态不允许删除多边形'
            : '无权限删除该多边形',
        details: null,
      });
    }
    if (baseVersion !== task.current_version) {
      throw new ApiError(409, {
        code: 'VERSION_CONFLICT',
        message: `数据已被他人修改（本地基准 v${baseVersion}，最新为 v${task.current_version}），请刷新`,
        details: null,
      });
    }

    const list = this.polygons[targetTaskId];
    list.splice(targetIndex, 1);
    const nextVersion = task.current_version + 1;
    const ts = nowIso();
    list.forEach((f) => {
      f.properties.version = nextVersion;
    });
    task.current_version = nextVersion;
    task.updated_at = ts;

    this.versions[targetTaskId] = [
      {
        version: nextVersion,
        change_type: 'delete',
        change_log: reason?.trim() ? reason.trim() : '删除多边形',
        changed_by: { id: user.id, username: user.username },
        changed_at: ts,
        polygon_count: list.length,
        affected_ids: [polygonId],
      },
      ...(this.versions[targetTaskId] ?? []),
    ];

    return {
      version: nextVersion,
      deleted_id: polygonId,
    };
  }

  async getStats(
    taskId: string,
    user: User,
    opts?: { bbox?: BBox; ids?: string[] },
  ): Promise<Stats> {
    await this.delay(75);
    const task = this.assertTaskVisible(taskId, user);
    if (!canViewTaskPolygons(task)) {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '当前任务状态无法计算面积统计',
        details: null,
      });
    }

    let scope: 'task' | 'bbox' | 'ids' = 'task';
    let list = this.polygons[taskId] ?? [];
    if (opts?.ids && opts.ids.length > 0) {
      scope = 'ids';
      const set = new Set(opts.ids);
      list = list.filter((f) => set.has(f.id));
    } else if (opts?.bbox) {
      scope = 'bbox';
      list = list.filter((f) => geometryIntersectsBBox(f.geometry, opts.bbox!));
    }

    const buckets = new Map<ClassId, { area_m2: number; count: number }>();
    ALL_CLASS_IDS.forEach((cid) => buckets.set(cid, { area_m2: 0, count: 0 }));

    let totalM2 = 0;
    for (const f of list) {
      const b = buckets.get(f.properties.class_id)!;
      b.area_m2 += f.properties.area_m2;
      b.count += 1;
      totalM2 += f.properties.area_m2;
    }

    const totalAreaM2 = Number(totalM2.toFixed(2));
    const totalAreaMu = Number((totalAreaM2 / MU_DIVISOR).toFixed(4));

    const items: StatsItem[] = ALL_CLASS_IDS.map((cid) => {
      const b = buckets.get(cid)!;
      const m2 = Number(b.area_m2.toFixed(2));
      const mu = Number((m2 / MU_DIVISOR).toFixed(4));
      return {
        class_id: cid,
        area_m2: m2,
        area_mu: mu,
        polygon_count: b.count,
        ratio: totalAreaM2 > 0 ? Number((m2 / totalAreaM2).toFixed(4)) : 0,
      };
    });

    return {
      task_id: task.id,
      version: task.current_version,
      scope,
      total_area_m2: totalAreaM2,
      total_area_mu: totalAreaMu,
      items,
    };
  }

  async listVersions(taskId: string, user: User): Promise<{ items: Version[] }> {
    await this.delay(70);
    this.assertTaskVisible(taskId, user);
    return { items: clone(this.versions[taskId] ?? []) };
  }

  async submitReview(taskId: string, comment: string | null, user: User): Promise<Task> {
    await this.delay(130);
    const task = this.assertTaskVisible(taskId, user);
    if (!canSubmitTaskReview(task, user)) {
      throw new ApiError(task.status !== 'reviewing' ? 409 : 403, {
        code: task.status !== 'reviewing' ? 'TASK_STATE_INVALID' : 'FORBIDDEN',
        message: '仅任务负责人可在“待审核”状态下提交审核',
        details: null,
      });
    }
    const ts = nowIso();
    const record: ReviewRecord = {
      action: 'submit',
      comment: comment?.trim() || null,
      by: { id: user.id, username: user.username },
      at: ts,
    };
    task.last_review = record;
    task.updated_at = ts;
    // 契约 §4.2 #10：提交审核写一条审计记录，版本号不变
    this.versions[taskId] = [
      {
        version: task.current_version,
        change_type: 'submit',
        change_log: record.comment ?? '提交审核',
        changed_by: { id: user.id, username: user.username },
        changed_at: ts,
        polygon_count: (this.polygons[taskId] ?? []).length,
        affected_ids: [],
      },
      ...(this.versions[taskId] ?? []),
    ];
    return clone(task);
  }

  async reviewTask(
    taskId: string,
    action: 'approve' | 'reject',
    comment: string | null,
    user: User,
  ): Promise<Task> {
    await this.delay(140);
    const task = this.assertTaskVisible(taskId, user);
    if (!canReviewTask(task, user)) {
      throw new ApiError(task.status !== 'reviewing' ? 409 : 403, {
        code: task.status !== 'reviewing' ? 'TASK_STATE_INVALID' : 'FORBIDDEN',
        message: '仅审核员或管理员可在“待审核”状态下执行审核',
        details: null,
      });
    }
    if (action === 'reject' && !(comment ?? '').trim()) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '驳回时必须填写审核意见',
        details: [{ field: 'comment', message: '驳回意见不能为空' }],
      });
    }

    const ts = nowIso();
    const record: ReviewRecord = {
      action,
      comment: comment?.trim() || null,
      by: { id: user.id, username: user.username },
      at: ts,
    };
    task.last_review = record;
    task.updated_at = ts;
    if (action === 'approve') {
      task.status = 'done';
    }
    this.versions[taskId] = [
      {
        version: task.current_version,
        change_type: action,
        change_log: record.comment ?? (action === 'approve' ? '审核通过' : '审核驳回'),
        changed_by: { id: user.id, username: user.username },
        changed_at: ts,
        polygon_count: (this.polygons[taskId] ?? []).length,
        affected_ids: [],
      },
      ...(this.versions[taskId] ?? []),
    ];
    return clone(task);
  }

  /**
   * 仅用于 Mock 联调测试：模拟另一协作者在后台推进版本号，从而触发前端下一次写操作收到 409 VERSION_CONFLICT
   */
  simulateExternalVersionBump(taskId: string): number {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return 0;
    const nextVersion = task.current_version + 1;
    const ts = nowIso();
    task.current_version = nextVersion;
    task.updated_at = ts;
    const list = this.polygons[taskId] ?? [];
    list.forEach((f) => {
      f.properties.version = nextVersion;
    });
    this.versions[taskId] = [
      {
        version: nextVersion,
        change_type: 'update',
        change_log: '模拟外部并发修改（用于验证 409 版本冲突拦截）',
        changed_by: { id: 'u-reviewer-li', username: 'li_reviewer' },
        changed_at: ts,
        polygon_count: list.length,
        affected_ids: list[0] ? [list[0].id] : [],
      },
      ...(this.versions[taskId] ?? []),
    ];
    return nextVersion;
  }

  users: User[] = clone(DEMO_USERS);
  passwords: Record<string, string> = { ...DEMO_CREDENTIALS };

  async login(payload: LoginRequest): Promise<LoginResponse> {
    await this.delay(140);
    const uname = (payload.username ?? '').trim();
    const pwd = payload.password ?? '';
    const found = this.users.find((u) => u.username === uname);
    if (!found || this.passwords[uname] !== pwd) {
      throw new ApiError(401, {
        code: 'AUTH_INVALID_CREDENTIALS',
        message: '用户名或密码错误',
        details: null,
      });
    }
    if (!found.is_active) {
      throw new ApiError(401, {
        code: 'AUTH_INVALID_CREDENTIALS',
        message: '账号已停用',
        details: null,
      });
    }
    return {
      access_token: `mock-access-${found.id}-${Date.now()}`,
      refresh_token: `mock-refresh-${found.id}-${Date.now()}`,
      token_type: 'bearer',
      expires_in: 86400,
      user: clone(found),
    };
  }

  async register(payload: {
    username: string;
    password: string;
    display_name?: string | null;
  }): Promise<User> {
    await this.delay(150);
    const uname = (payload.username ?? '').trim();
    if (!/^[a-zA-Z0-9_]{3,32}$/.test(uname)) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '用户名需为 3–32 位字母、数字或下划线',
        details: [{ field: 'username', message: '用户名格式不正确' }],
      });
    }
    if (!payload.password || payload.password.length < 6) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '密码长度至少为 6 位',
        details: [{ field: 'password', message: '密码至少 6 位' }],
      });
    }
    if (this.users.some((u) => u.username.toLowerCase() === uname.toLowerCase())) {
      throw new ApiError(409, {
        code: 'USERNAME_TAKEN',
        message: '用户名已存在',
        details: null,
      });
    }
    const created: User = {
      id: makeUuid('u'),
      username: uname,
      role: 'surveyor',
      display_name: payload.display_name?.trim() || null,
      is_active: true,
      created_at: nowIso(),
    };
    this.users.push(created);
    this.passwords[uname] = payload.password;
    return clone(created);
  }

  private mergeBBoxes(boxes: BBox[]): BBox | null {
    if (boxes.length === 0) return null;
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    for (const [x1, y1, x2, y2] of boxes) {
      if (x1 < minLng) minLng = x1;
      if (y1 < minLat) minLat = y1;
      if (x2 > maxLng) maxLng = x2;
      if (y2 > maxLat) maxLat = y2;
    }
    return [
      Number(minLng.toFixed(6)),
      Number(minLat.toFixed(6)),
      Number(maxLng.toFixed(6)),
      Number(maxLat.toFixed(6)),
    ];
  }

  private generatePredictedPolygonsForImages(
    images: ImageItem[],
    nextVersion: number,
  ): PolygonFeature[] {
    const ts = nowIso();
    const results: PolygonFeature[] = [];

    const templates: Array<{
      classId: ClassId;
      confidence: number;
      normPts: Array<[number, number]>;
    }> = [
      // Large northern agricultural / vegetated block
      {
        classId: 7,
        confidence: 0.93,
        normPts: [
          [0.05, 0.56],
          [0.44, 0.54],
          [0.47, 0.92],
          [0.07, 0.94],
        ],
      },
      // Eastern woodland / vegetation belt
      {
        classId: 6,
        confidence: 0.91,
        normPts: [
          [0.52, 0.58],
          [0.93, 0.56],
          [0.95, 0.93],
          [0.54, 0.91],
        ],
      },
      // Central arterial road strip
      {
        classId: 3,
        confidence: 0.89,
        normPts: [
          [0.04, 0.45],
          [0.96, 0.43],
          [0.96, 0.51],
          [0.04, 0.53],
        ],
      },
      // South-west residential / industrial building cluster
      {
        classId: 2,
        confidence: 0.94,
        normPts: [
          [0.08, 0.14],
          [0.33, 0.13],
          [0.35, 0.39],
          [0.09, 0.40],
        ],
      },
      // Secondary building footprint
      {
        classId: 2,
        confidence: 0.86,
        normPts: [
          [0.39, 0.16],
          [0.57, 0.15],
          [0.58, 0.37],
          [0.38, 0.38],
        ],
      },
      // Low-confidence barren plot (flagged for surveyor QC correction)
      {
        classId: 5,
        confidence: 0.43,
        normPts: [
          [0.61, 0.17],
          [0.76, 0.16],
          [0.77, 0.38],
          [0.61, 0.39],
        ],
      },
      // South-east pond / canal water body
      {
        classId: 4,
        confidence: 0.92,
        normPts: [
          [0.79, 0.10],
          [0.95, 0.12],
          [0.94, 0.39],
          [0.80, 0.37],
        ],
      },
      // Background edge apron
      {
        classId: 1,
        confidence: 0.78,
        normPts: [
          [0.06, 0.04],
          [0.36, 0.04],
          [0.35, 0.11],
          [0.06, 0.10],
        ],
      },
    ];

    images.forEach((img, imgIdx) => {
      const [minLng, minLat, maxLng, maxLat] = img.bbox;
      const w = maxLng - minLng || 0.008;
      const h = maxLat - minLat || 0.006;

      // Deterministic subtle variation per image so batch scenes aren't identical clones
      let seed = imgIdx * 97 + 13;
      for (let i = 0; i < img.filename.length; i++) {
        seed = (seed * 31 + img.filename.charCodeAt(i)) >>> 0;
      }
      const jitter = (scale: number) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return ((seed / 4294967296) - 0.5) * scale;
      };

      templates.forEach((tpl, tplIdx) => {
        const ring: Position[] = tpl.normPts.map(([nx, ny]) => {
          const jx = Math.max(0.02, Math.min(0.98, nx + jitter(0.035)));
          const jy = Math.max(0.02, Math.min(0.98, ny + jitter(0.035)));
          return [
            Number((minLng + jx * w).toFixed(6)),
            Number((minLat + jy * h).toFixed(6)),
          ];
        });
        ring.push([ring[0][0], ring[0][1]]);

        const conf =
          tpl.confidence < 0.5
            ? Number((0.41 + Math.abs(jitter(0.06))).toFixed(2))
            : Number(Math.min(0.98, Math.max(0.72, tpl.confidence + jitter(0.06))).toFixed(2));

        const feature = makeSeedFeature(
          `poly-ai-${img.id.slice(-4)}-${String(tplIdx + 1).padStart(2, '0')}`,
          tpl.classId,
          { type: 'Polygon', coordinates: [ring] },
          {
            confidence: conf,
            source: 'ai',
            version: nextVersion,
            updatedInVersion: nextVersion,
            modifiedBy: null,
            modifiedAt: ts,
            reason: null,
          },
        );
        results.push(feature);
      });
    });

    return results;
  }

  async uploadImages(
    taskId: string,
    files: File[],
    user: User,
    opts?: { allowStandardImages?: boolean; onProgress?: (percent: number) => void },
  ): Promise<ImageUploadResponse> {
    const task = this.assertTaskVisible(taskId, user);
    if (user.role === 'reviewer' || (user.role === 'surveyor' && task.owner.id !== user.id)) {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '无权限向该任务上传影像',
        details: null,
      });
    }
    if (!['pending', 'uploading', 'failed'].includes(task.status)) {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '仅待上传、待分析或分析失败状态的任务允许导入影像',
        details: null,
      });
    }
    if (!files || files.length === 0) {
      throw new ApiError(400, {
        code: 'VALIDATION_ERROR',
        message: '请至少选择一个影像文件',
        details: null,
      });
    }

    const existing = this.images[taskId] ?? [];
    if (existing.length + files.length > 50) {
      throw new ApiError(400, {
        code: 'IMAGE_LIMIT_EXCEEDED',
        message: `单个任务最多支持 50 景影像（当前已有 ${existing.length} 景）`,
        details: null,
      });
    }

    opts?.onProgress?.(10);

    const MAX_BYTES = 200 * 1024 * 1024;
    const allowStd = opts?.allowStandardImages !== false;
    const uploaded: ImageItem[] = [];
    const failed: ImageUploadFailure[] = [];

    // Fallback anchor tile grid only used when an uploaded file has no GeoTIFF CRS / EXIF GPS tags
    let hash = 0;
    for (let i = 0; i < taskId.length; i++) {
      hash = (hash * 33 + taskId.charCodeAt(i)) >>> 0;
    }
    const baseLng = task.bbox ? task.bbox[0] : 120.06 + (hash % 12) * 0.014;
    const baseLat = task.bbox ? task.bbox[1] : 30.28 + ((hash >> 3) % 10) * 0.011;
    const tileW = 0.0082;
    const tileH = 0.0062;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const lower = file.name.toLowerCase();
      const isTiff = lower.endsWith('.tif') || lower.endsWith('.tiff');
      const isStdImg = /\.(png|jpe?g|webp)$/.test(lower);

      if (!isTiff && !(allowStd && isStdImg)) {
        failed.push({
          filename: file.name,
          code: 'IMAGE_FORMAT_INVALID',
          message: allowStd
            ? '仅支持 GeoTIFF (.tif/.tiff) 或无人机航拍图 (.jpg/.png/.webp)'
            : '仅支持 GeoTIFF (.tif/.tiff) 格式影像',
        });
        continue;
      }

      if (file.size > MAX_BYTES) {
        failed.push({
          filename: file.name,
          code: 'IMAGE_TOO_LARGE',
          message: '单文件大小超过 200 MB 上限',
        });
        continue;
      }

      const slotIndex = existing.length + uploaded.length;
      const col = slotIndex % 3;
      const row = Math.floor(slotIndex / 3);
      const fallbackBbox: BBox = [
        Number((baseLng + col * tileW).toFixed(6)),
        Number((baseLat + row * tileH).toFixed(6)),
        Number((baseLng + (col + 1) * tileW).toFixed(6)),
        Number((baseLat + (row + 1) * tileH).toFixed(6)),
      ];

      let width = 4096;
      let height = 3072;
      let crs = 'EPSG:32650';
      let resolutionM = 0.15;
      let imgBbox: BBox = fallbackBbox;
      let geoSource: ParsedGeoSource = 'mock_grid';
      let geoNote: string | undefined;
      let capturedAt: string | null = file.lastModified
        ? new Date(file.lastModified).toISOString()
        : null;
      let previewBlobUrl: string | null = null;

      if (isTiff) {
        const parsed = await parseGeoTiffFile(file);
        if (parsed) {
          width = parsed.width;
          height = parsed.height;
          crs = parsed.crs;
          resolutionM = parsed.resolution_m;
          if (parsed.bbox) {
            imgBbox = parsed.bbox;
          }
          geoSource = parsed.geo_source;
          geoNote = parsed.geo_note;
          capturedAt = parsed.captured_at ?? capturedAt;
          previewBlobUrl = parsed.preview_blob_url;
        }
      } else if (isStdImg) {
        const parsed = await parseStandardImageGeo(file);
        width = parsed.width;
        height = parsed.height;
        crs = parsed.crs;
        resolutionM = parsed.resolution_m;
        if (parsed.bbox) {
          imgBbox = parsed.bbox;
        }
        geoSource = parsed.geo_source;
        geoNote = parsed.geo_note;
        capturedAt = parsed.captured_at ?? capturedAt;
        previewBlobUrl = parsed.preview_blob_url;
      }

      const patchesCount = Math.max(1, Math.ceil(width / 1024) * Math.ceil(height / 1024));
      const imgId = makeUuid('img');
      const ts = nowIso();

      const item: ImageItem = {
        id: imgId,
        task_id: taskId,
        filename: file.name,
        size_bytes: file.size || 84_500_000,
        width,
        height,
        crs,
        resolution_m: resolutionM,
        bbox: imgBbox,
        patches_count: patchesCount,
        captured_at: capturedAt,
        preview_url: `/api/v1/images/${imgId}/preview`,
        created_at: ts,
        geo_source: geoSource,
        geo_note: geoNote,
      };

      if (previewBlobUrl) {
        this.previewCache[imgId] = previewBlobUrl;
        this.userUploadedPreviews.add(imgId);
      }

      uploaded.push(item);
      opts?.onProgress?.(Math.min(95, 10 + Math.round(((i + 1) / files.length) * 85)));
    }

    opts?.onProgress?.(100);
    await this.delay(90);

    if (uploaded.length > 0) {
      const nextList = [...existing, ...uploaded];
      this.images[taskId] = nextList;
      task.image_count = nextList.length;
      task.bbox = this.mergeBBoxes(nextList.map((img) => img.bbox));
      if (task.status === 'pending') {
        task.status = 'uploading';
      }
      task.updated_at = nowIso();
    }

    return {
      uploaded: clone(uploaded),
      failed,
    };
  }

  async deleteImage(imageId: string, user: User): Promise<void> {
    await this.delay(100);
    let targetTaskId: string | null = null;
    for (const [tid, imgs] of Object.entries(this.images)) {
      if (imgs.some((img) => img.id === imageId)) {
        targetTaskId = tid;
        break;
      }
    }
    if (!targetTaskId) {
      throw new ApiError(404, {
        code: 'NOT_FOUND',
        message: '影像不存在或已被删除',
        details: null,
      });
    }
    const task = this.assertTaskVisible(targetTaskId, user);
    if (user.role === 'reviewer' || (user.role === 'surveyor' && task.owner.id !== user.id)) {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '无权限删除该影像',
        details: null,
      });
    }
    if (!['pending', 'uploading', 'failed'].includes(task.status)) {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '当前任务状态不允许删除影像',
        details: null,
      });
    }

    const nextList = (this.images[targetTaskId] ?? []).filter((img) => img.id !== imageId);
    this.images[targetTaskId] = nextList;
    const oldUrl = this.previewCache[imageId];
    if (oldUrl && oldUrl.startsWith('blob:') && typeof URL !== 'undefined') {
      URL.revokeObjectURL(oldUrl);
    }
    delete this.previewCache[imageId];
    this.userUploadedPreviews.delete(imageId);

    task.image_count = nextList.length;
    task.bbox = this.mergeBBoxes(nextList.map((img) => img.bbox));
    if (nextList.length === 0) {
      task.status = 'pending';
    }
    task.updated_at = nowIso();
  }

  async startInference(
    taskId: string,
    payload: StartInferenceRequest | undefined,
    user: User,
  ): Promise<StartInferenceResponse> {
    await this.delay(140);
    const task = this.assertTaskVisible(taskId, user);
    if (user.role === 'reviewer' || (user.role === 'surveyor' && task.owner.id !== user.id)) {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '无权限启动该任务的 AI 推理',
        details: null,
      });
    }
    if (task.status !== 'uploading' && task.status !== 'failed') {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '仅“待分析”或“分析失败”状态的任务可启动模型预测',
        details: null,
      });
    }
    const taskImages = this.images[taskId] ?? [];
    if (taskImages.length === 0) {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '该任务尚未导入任何影像，请先上传航拍图',
        details: null,
      });
    }

    const targetImages =
      payload?.image_ids && payload.image_ids.length > 0
        ? taskImages.filter((img) => payload.image_ids!.includes(img.id))
        : taskImages;

    if (targetImages.length === 0) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '未匹配到有效的待推理影像',
        details: null,
      });
    }

    const model = payload?.model || 'convnext-b-upernet';
    const tta = Boolean(payload?.tta);
    const patchesTotal = targetImages.reduce((acc, img) => acc + img.patches_count, 0);
    const startedAt = nowIso();
    const imgEntries = targetImages.map((img, idx) => ({
      image_id: img.id,
      inference_id: makeUuid('inf'),
      status: (idx === 0 ? 'running' : 'queued') as Progress['images'][number]['status'],
      patches_total: img.patches_count,
      patches_done: 0,
    }));

    const progress: Progress = {
      task_id: taskId,
      status: 'running',
      percent: 0,
      patches_total: patchesTotal,
      patches_done: 0,
      current_image_id: targetImages[0]?.id ?? null,
      current_patch: 1,
      eta_seconds: Math.max(3, Math.round(targetImages.length * (tta ? 3.2 : 2.2))),
      error: null,
      started_at: startedAt,
      finished_at: null,
      images: imgEntries,
    };

    const durationMs = Math.min(7500, Math.max(3800, targetImages.length * (tta ? 2200 : 1600)));
    this.inferenceJobs[taskId] = {
      model,
      tta,
      imageIds: targetImages.map((i) => i.id),
      startedAtMs: Date.now(),
      durationMs,
      progress,
    };

    task.status = 'inferring';
    task.updated_at = startedAt;

    return {
      task_id: taskId,
      inference_ids: imgEntries.map((e) => e.inference_id),
      patches_total: patchesTotal,
    };
  }

  async getInferenceProgress(taskId: string, user: User): Promise<Progress> {
    await this.delay(70);
    const task = this.assertTaskVisible(taskId, user);

    // Auto-bootstrap live job for pre-seeded 'inferring' task (e.g., t-2026-xiaoshan-04)
    if (task.status === 'inferring' && !this.inferenceJobs[taskId]) {
      const imgs = this.images[taskId] ?? [];
      const patchesTotal = Math.max(1, imgs.reduce((acc, img) => acc + img.patches_count, 0));
      const startedAt = task.updated_at || nowIso();
      this.inferenceJobs[taskId] = {
        model: 'convnext-b-upernet',
        tta: false,
        imageIds: imgs.map((i) => i.id),
        startedAtMs: Date.now() - 2000,
        durationMs: 5500,
        progress: {
          task_id: taskId,
          status: 'running',
          percent: 35,
          patches_total: patchesTotal,
          patches_done: Math.floor(patchesTotal * 0.35),
          current_image_id: imgs[0]?.id ?? null,
          current_patch: Math.max(1, Math.floor(patchesTotal * 0.35)),
          eta_seconds: 4,
          error: null,
          started_at: startedAt,
          finished_at: null,
          images: imgs.map((img, idx) => ({
            image_id: img.id,
            inference_id: makeUuid('inf'),
            status: idx === 0 ? 'running' : 'queued',
            patches_total: img.patches_count,
            patches_done: 0,
          })),
        },
      };
    }

    const job = this.inferenceJobs[taskId];

    if (task.status === 'inferring' && job && job.progress.status === 'running') {
      const elapsed = Date.now() - job.startedAtMs;
      const ratio = Math.min(1, elapsed / job.durationMs);
      const total = Math.max(1, job.progress.patches_total);

      if (ratio >= 1) {
        // Complete inference: write predicted polygons into new version & transition to reviewing
        const targetImgs = (this.images[taskId] ?? []).filter((img) =>
          job.imageIds.includes(img.id),
        );
        const nextVersion = task.current_version + 1;
        const predicted = this.generatePredictedPolygonsForImages(
          targetImgs.length > 0 ? targetImgs : this.images[taskId] ?? [],
          nextVersion,
        );
        const finishedAt = nowIso();

        this.polygons[taskId] = predicted;
        task.current_version = nextVersion;
        task.status = 'reviewing';
        task.updated_at = finishedAt;

        // Refresh synthetic ortho previews for non-user-uploaded GeoTIFFs so they align with predicted polygons
        for (const img of this.images[taskId] ?? []) {
          if (!this.userUploadedPreviews.has(img.id)) {
            delete this.previewCache[img.id];
          }
        }

        this.versions[taskId] = [
          {
            version: nextVersion,
            change_type: 'ai_infer',
            change_log: `${job.model}${job.tta ? ' + TTA' : ''} 预测完成，共生成 ${predicted.length} 个 7 类地表多边形`,
            changed_by: null,
            changed_at: finishedAt,
            polygon_count: predicted.length,
            affected_ids: [],
          },
          ...(this.versions[taskId] ?? []),
        ];

        job.progress = {
          ...job.progress,
          status: 'succeeded',
          percent: 100,
          patches_done: total,
          current_image_id: null,
          current_patch: total,
          eta_seconds: 0,
          finished_at: finishedAt,
          images: job.progress.images.map((im) => ({
            ...im,
            status: 'succeeded',
            patches_done: im.patches_total,
          })),
        };
      } else {
        const done = Math.min(total - 1, Math.floor(total * ratio));
        let remaining = done;
        let currentImgId: string | null = null;
        let currentPatch = 1;

        const nextImages = job.progress.images.map((im) => {
          if (remaining >= im.patches_total) {
            remaining -= im.patches_total;
            return { ...im, status: 'succeeded' as const, patches_done: im.patches_total };
          }
          if (!currentImgId) {
            currentImgId = im.image_id;
            currentPatch = remaining + 1;
            const partial = remaining;
            remaining = 0;
            return { ...im, status: 'running' as const, patches_done: partial };
          }
          return { ...im, status: 'queued' as const, patches_done: 0 };
        });

        job.progress = {
          ...job.progress,
          status: 'running',
          percent: Math.min(99, Math.floor((done / total) * 100)),
          patches_done: done,
          current_image_id: currentImgId,
          current_patch: currentPatch,
          eta_seconds: Math.max(1, Math.ceil((job.durationMs - elapsed) / 1000)),
          images: nextImages,
        };
      }

      return clone(job.progress);
    }

    if (job) {
      return clone(job.progress);
    }

    if (task.status === 'failed') {
      const imgs = this.images[taskId] ?? [];
      return {
        task_id: taskId,
        status: 'failed',
        percent: 38,
        patches_total: imgs.reduce((a, i) => a + i.patches_count, 0),
        patches_done: Math.floor(imgs.reduce((a, i) => a + i.patches_count, 0) * 0.38),
        current_image_id: imgs[0]?.id ?? null,
        current_patch: 17,
        eta_seconds: null,
        error: '切片 #17 GPU 显存溢出（CUDA OOM），建议关闭 TTA 或重试模型推理',
        started_at: task.created_at,
        finished_at: task.updated_at,
        images: imgs.map((img, idx) => ({
          image_id: img.id,
          inference_id: `inf-failed-${idx + 1}`,
          status: idx === 0 ? 'failed' : 'queued',
          patches_total: img.patches_count,
          patches_done: idx === 0 ? Math.min(img.patches_count, 16) : 0,
        })),
      };
    }

    // Contract §4.4 #17: Never inferred yet -> status=null, percent=0
    return {
      task_id: taskId,
      status: null,
      percent: 0,
      patches_total: (this.images[taskId] ?? []).reduce((a, i) => a + i.patches_count, 0),
      patches_done: 0,
      current_image_id: null,
      current_patch: null,
      eta_seconds: null,
      error: null,
      started_at: null,
      finished_at: null,
      images: [],
    };
  }

  async cancelInference(taskId: string, user: User): Promise<Task> {
    await this.delay(110);
    const task = this.assertTaskVisible(taskId, user);
    if (user.role === 'reviewer' || (user.role === 'surveyor' && task.owner.id !== user.id)) {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '无权限取消该任务推理',
        details: null,
      });
    }
    if (task.status !== 'inferring') {
      throw new ApiError(409, {
        code: 'TASK_STATE_INVALID',
        message: '当前任务未处于推理中，无法取消',
        details: null,
      });
    }

    const ts = nowIso();
    task.status = 'uploading';
    task.updated_at = ts;

    const job = this.inferenceJobs[taskId];
    if (job) {
      job.progress = {
        ...job.progress,
        status: 'cancelled',
        eta_seconds: null,
        finished_at: ts,
        images: job.progress.images.map((im) =>
          im.status === 'succeeded' ? im : { ...im, status: 'cancelled' },
        ),
      };
    }

    return clone(task);
  }

  async listUsers(user: User): Promise<{ items: User[] }> {
    await this.delay(80);
    if (user.role !== 'admin') {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '仅系统管理员可查看用户权限列表',
        details: null,
      });
    }
    return { items: clone(DEMO_USERS) };
  }

  async updateUser(
    targetUserId: string,
    payload: { role?: User['role']; is_active?: boolean },
    user: User,
  ): Promise<User> {
    await this.delay(100);
    if (user.role !== 'admin') {
      throw new ApiError(403, {
        code: 'FORBIDDEN',
        message: '仅系统管理员可修改用户角色与启停状态',
        details: null,
      });
    }
    const target = DEMO_USERS.find((u) => u.id === targetUserId);
    if (!target) {
      throw new ApiError(404, {
        code: 'NOT_FOUND',
        message: '目标用户不存在',
        details: null,
      });
    }
    if (target.id === user.id && payload.is_active === false) {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: '管理员不能停用当前登录的自身账号（契约 §4.8 #32）',
        details: [{ field: 'is_active', message: '不能停用自身账号' }],
      });
    }
    if (payload.role !== undefined) {
      target.role = payload.role;
    }
    if (payload.is_active !== undefined) {
      target.is_active = payload.is_active;
    }
    return clone(target);
  }
}

export const mockDb = new MockDatabase();
