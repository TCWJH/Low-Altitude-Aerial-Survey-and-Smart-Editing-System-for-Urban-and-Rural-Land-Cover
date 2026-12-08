import { apiClient, getStoredAccessToken, setStoredTokens } from './client';
import { DEMO_USERS, mockDb } from './mockServer';
import { LAND_COVER_MAP } from '../constants/landCover';
import { useAuthStore } from '../stores/authStore';
import {
  ApiError,
  type BBox,
  type AuditLogEntry,
  type BatchWriteResponse,
  type ClassId,
  type CreatePolygonRequest,
  type CreateTaskRequest,
  type ExportCrs,
  type ExportFormat,
  type HarmonizeRequest,
  type HarmonizeResult,
  type ImageItem,
  type ImageUploadResponse,
  type InferenceModel,
  type LoginRequest,
  type LoginResponse,
  type NotificationItem,
  type NotificationPayload,
  type PaginatedResponse,
  type ReviewIssue,
  type PolygonCollection,
  type PolygonDeleteResponse,
  type PolygonFeature,
  type PolygonWriteResponse,
  type Progress,
  type PolygonBatchRequest,
  type QualityGateReport,
  type StartInferenceRequest,
  type StartInferenceResponse,
  type Stats,
  type Task,
  type TaskListParams,
  type TrashTask,
  type UpdatePolygonRequest,
  type UpdateTaskRequest,
  type User,
  type UserBrief,
  type Version,
} from '../types/api';

/**
 * 全局 Mock 开关集中控制点（严格遵守 AGENTS.md §7）
 *
 * 默认必须是 false（连真实后端）：原来写成 `!== 'false'` 时，任何没注入
 * VITE_USE_MOCK 的构建都会退化成 mock 数据，产物看着能点、其实一条请求都不发，
 * 排查起来极费时间。现在只有显式 `VITE_USE_MOCK=true` 才走 mock。
 */
export const USE_MOCK: boolean = import.meta.env.VITE_USE_MOCK === 'true';

function getCurrentUserOrThrow(): User {
  const user = useAuthStore.getState().user;
  if (!user) {
    throw new Error('尚未登录');
  }
  return user;
}

export const authApi = {
  async login(payload: LoginRequest): Promise<LoginResponse> {
    if (USE_MOCK) {
      const res = await mockDb.login(payload);
      setStoredTokens(res.access_token, res.refresh_token);
      return res;
    }
    const { data } = await apiClient.post<LoginResponse>('/auth/login', payload);
    setStoredTokens(data.access_token, data.refresh_token);
    return data;
  },

  async register(payload: {
    username: string;
    password: string;
    display_name?: string | null;
  }): Promise<User> {
    if (USE_MOCK) {
      return mockDb.register(payload);
    }
    const { data } = await apiClient.post<User>('/auth/register', payload);
    return data;
  },

  async me(): Promise<User> {
    if (USE_MOCK) {
      return getCurrentUserOrThrow();
    }
    const { data } = await apiClient.get<User>('/auth/me');
    return data;
  },

  listDemoUsers(): User[] {
    return DEMO_USERS;
  },
};

export const tasksApi = {
  async list(params: TaskListParams = {}): Promise<PaginatedResponse<Task>> {
    if (USE_MOCK) {
      return mockDb.listTasks(params, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.get<PaginatedResponse<Task>>('/tasks', {
      params: {
        page: params.page ?? 1,
        page_size: params.page_size ?? 20,
        status: params.status?.length ? params.status.join(',') : undefined,
        keyword: params.keyword || undefined,
        mine: params.mine ? true : undefined,
        sort: params.sort ?? 'created_at_desc',
        assigned: params.assigned ? true : undefined,
      },
    });
    return data;
  },

  async get(taskId: string): Promise<Task> {
    if (USE_MOCK) {
      return mockDb.getTask(taskId, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.get<Task>(`/tasks/${taskId}`);
    return data;
  },

  async create(payload: CreateTaskRequest): Promise<Task> {
    if (USE_MOCK) {
      return mockDb.createTask(payload, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.post<Task>('/tasks', payload);
    return data;
  },

  async update(taskId: string, payload: UpdateTaskRequest): Promise<Task> {
    if (USE_MOCK) {
      return mockDb.updateTask(taskId, payload, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.patch<Task>(`/tasks/${taskId}`, payload);
    return data;
  },

  async remove(taskId: string, reason?: string | null): Promise<void> {
    if (USE_MOCK) {
      return mockDb.deleteTask(taskId, getCurrentUserOrThrow());
    }
    // [加固] 删除已改为软删除：任务进回收站，30 天后由后端定时清理
    await apiClient.delete(`/tasks/${taskId}`, {
      params: reason ? { reason } : undefined,
    });
  },

  /** [加固] 回收站列表（管理员看全部，其他人只看自己删的） */
  async trash(page = 1, pageSize = 20): Promise<PaginatedResponse<TrashTask>> {
    if (USE_MOCK) {
      const empty: PaginatedResponse<TrashTask> = {
        items: [],
        total: 0,
        page,
        page_size: pageSize,
      };
      return empty;
    }
    const { data } = await apiClient.get<PaginatedResponse<TrashTask>>('/tasks/trash', {
      params: { page, page_size: pageSize },
    });
    return data;
  },

  /** [加固] 从回收站恢复 */
  async restore(taskId: string): Promise<Task> {
    if (USE_MOCK) {
      throw new ApiError(400, { code: 'MOCK_UNSUPPORTED', message: 'MOCK 环境不支持回收站', details: null });
    }
    const { data } = await apiClient.post<Task>(`/tasks/${taskId}/restore`);
    return data;
  },

  /** [加固] 归档（已交付成果下架，不删数据） */
  async archive(taskId: string): Promise<Task> {
    if (USE_MOCK) {
      throw new ApiError(400, { code: 'MOCK_UNSUPPORTED', message: 'MOCK 环境不支持归档', details: null });
    }
    const { data } = await apiClient.post<Task>(`/tasks/${taskId}/archive`);
    return data;
  },

  /** [加固] 取消归档 */
  async unarchive(taskId: string): Promise<Task> {
    if (USE_MOCK) {
      throw new ApiError(400, { code: 'MOCK_UNSUPPORTED', message: 'MOCK 环境不支持取消归档', details: null });
    }
    const { data } = await apiClient.post<Task>(`/tasks/${taskId}/unarchive`);
    return data;
  },

  async submit(taskId: string, comment?: string | null): Promise<Task> {
    if (USE_MOCK) {
      return mockDb.submitReview(taskId, comment ?? null, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.post<Task>(`/tasks/${taskId}/submit`, {
      comment: comment ?? null,
    });
    return data;
  },

  async review(
    taskId: string,
    payload: { action: 'approve' | 'reject'; comment: string | null },
  ): Promise<Task> {
    if (USE_MOCK) {
      return mockDb.reviewTask(taskId, payload.action, payload.comment, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.post<Task>(`/tasks/${taskId}/review`, payload);
    return data;
  },
};

export const imagesApi = {
  async list(taskId: string): Promise<{ items: ImageItem[] }> {
    if (USE_MOCK) {
      return mockDb.listImages(taskId, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.get<{ items: ImageItem[] }>(`/tasks/${taskId}/images`);
    return data;
  },

  /**
   * 契约 §4.3 #12：POST /api/v1/tasks/{id}/images
   * multipart/form-data，字段名固定为 files，支持批量多文件与部分成功返回
   */
  async upload(
    taskId: string,
    files: File[],
    opts?: {
      allowStandardImagesInMock?: boolean;
      onUploadProgress?: (percent: number) => void;
    },
  ): Promise<ImageUploadResponse> {
    if (USE_MOCK) {
      return mockDb.uploadImages(taskId, files, getCurrentUserOrThrow(), {
        allowStandardImages: opts?.allowStandardImagesInMock,
        onProgress: opts?.onUploadProgress,
      });
    }
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }
    const { data } = await apiClient.post<ImageUploadResponse>(
      `/tasks/${taskId}/images`,
      formData,
      {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 300_000,
        onUploadProgress: (evt) => {
          if (!evt.total || !opts?.onUploadProgress) return;
          opts.onUploadProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
        },
      },
    );
    opts?.onUploadProgress?.(100);
    return data;
  },

  /**
   * 契约 §4.3 #14：DELETE /api/v1/images/{id}
   */
  async remove(imageId: string): Promise<void> {
    if (USE_MOCK) {
      return mockDb.deleteImage(imageId, getCurrentUserOrThrow());
    }
    await apiClient.delete(`/images/${imageId}`);
  },

  /**
   * 契约 §4.3 #15：POST /api/v1/tasks/{id}/harmonize
   * 把本期影像灰度对齐到参考期；会重写底图，耗时随影像体积增长，故单独放宽超时。
   */
  async harmonize(taskId: string, payload: HarmonizeRequest): Promise<HarmonizeResult> {
    if (USE_MOCK) {
      // mock 没有真实像素可算，返回一次「空成功」，让页面流程可完整走通而不误报失败
      return {
        images: [],
        method: 'histogram_match',
        gain: 1,
        offset: 0,
        reference_task_id: payload.reference_task_id,
        normalized: 0,
      };
    }
    const { data } = await apiClient.post<HarmonizeResult>(`/tasks/${taskId}/harmonize`, payload, {
      timeout: 120_000,
    });
    return data;
  },

  async getPreviewUrl(image: ImageItem): Promise<string> {
    if (USE_MOCK) {
      return mockDb.getImagePreviewDataUrl(image.id, image.task_id);
    }
    const { data } = await apiClient.get<Blob>(`/images/${image.id}/preview`, {
      responseType: 'blob',
    });
    return URL.createObjectURL(data);
  },
};

/**
 * 契约 §4.4 AI 模型推理编排接口（预留给自研分割模型后端）
 * - POST /api/v1/tasks/{id}/infer
 * - GET  /api/v1/tasks/{id}/progress
 * - WS   /api/v1/ws/tasks/{id}/progress?token=...
 * - POST /api/v1/tasks/{id}/cancel
 */
export const inferenceApi = {
  async getModel(): Promise<InferenceModel> {
    const { data } = await apiClient.get<InferenceModel>('/inference/model');
    return data;
  },

  async start(
    taskId: string,
    payload?: StartInferenceRequest,
  ): Promise<StartInferenceResponse> {
    if (USE_MOCK) {
      return mockDb.startInference(taskId, payload, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.post<StartInferenceResponse>(
      `/tasks/${taskId}/infer`,
      payload ?? {},
    );
    return data;
  },

  async getProgress(taskId: string): Promise<Progress> {
    if (USE_MOCK) {
      return mockDb.getInferenceProgress(taskId, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.get<Progress>(`/tasks/${taskId}/progress`);
    return data;
  },

  async cancel(taskId: string): Promise<Task> {
    if (USE_MOCK) {
      return mockDb.cancelInference(taskId, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.post<Task>(`/tasks/${taskId}/cancel`);
    return data;
  },

  /**
   * 预留 WebSocket 实时进度通道（USE_MOCK=false 时自动启用，断线回调退回 2s HTTP 轮询）
   */
  connectProgressWs(
    taskId: string,
    onProgress: (progress: Progress) => void,
    onFallbackToPolling: () => void,
  ): (() => void) | null {
    if (USE_MOCK || typeof window === 'undefined') {
      return null;
    }
    const token = getStoredAccessToken();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/v1/ws/tasks/${encodeURIComponent(
      taskId,
    )}/progress${token ? `?token=${encodeURIComponent(token)}` : ''}`;

    try {
      const ws = new WebSocket(wsUrl);
      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as Progress;
          onProgress(parsed);
        } catch {
          // ignore malformed payload
        }
      };
      ws.onerror = () => {
        onFallbackToPolling();
      };
      ws.onclose = () => {
        onFallbackToPolling();
      };
      return () => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      };
    } catch {
      onFallbackToPolling();
      return null;
    }
  },
};

export const polygonsApi = {
  async list(
    taskId: string,
    opts?: { version?: number; bbox?: BBox; class_ids?: ClassId[]; simplify?: number; limit?: number },
  ): Promise<PolygonCollection> {
    if (USE_MOCK) {
      return mockDb.listPolygons(taskId, getCurrentUserOrThrow(), {
        bbox: opts?.bbox,
        class_ids: opts?.class_ids,
      });
    }
    const { data } = await apiClient.get<PolygonCollection>(`/tasks/${taskId}/polygons`, {
      params: {
        version: opts?.version,
        bbox: opts?.bbox ? opts.bbox.join(',') : undefined,
        class_ids: opts?.class_ids?.length ? opts.class_ids.join(',') : undefined,
        // simplify 单位是米：缩得很远时让后端下发抽稀过的几何，否则 5000 个图斑要传几十 MB
        simplify: opts?.simplify && opts.simplify > 0 ? opts.simplify : undefined,
        limit: opts?.limit,
      },
    });
    return data;
  },

  async create(taskId: string, payload: CreatePolygonRequest): Promise<PolygonWriteResponse> {
    if (USE_MOCK) {
      return mockDb.createPolygon(taskId, payload, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.post<PolygonWriteResponse>(
      `/tasks/${taskId}/polygons`,
      payload,
    );
    return data;
  },

  async update(polygonId: string, payload: UpdatePolygonRequest): Promise<PolygonWriteResponse> {
    if (USE_MOCK) {
      return mockDb.updatePolygon(polygonId, payload, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.patch<PolygonWriteResponse>(
      `/polygons/${polygonId}`,
      payload,
    );
    return data;
  },

  async remove(
    polygonId: string,
    baseVersion: number,
    reason?: string | null,
  ): Promise<PolygonDeleteResponse> {
    if (USE_MOCK) {
      return mockDb.deletePolygon(
        polygonId,
        baseVersion,
        reason ?? null,
        getCurrentUserOrThrow(),
      );
    }
    const { data } = await apiClient.delete<PolygonDeleteResponse>(`/polygons/${polygonId}`, {
      params: {
        base_version: baseVersion,
        reason: reason || undefined,
      },
    });
    return data;
  },

  /**
   * [加固] 批量赋类 / 批量删除：一次事务只产生一个版本。
   * 逐个 PATCH 时每个图斑都会 bump current_version，选 50 块就产生 50 个版本，
   * 版本链会立刻不可读；所以批量必须走这个单一 ops 事务入口。
   */
  async batch(taskId: string, payload: PolygonBatchRequest): Promise<BatchWriteResponse> {
    if (USE_MOCK) {
      throw new ApiError(400, { code: 'MOCK_UNSUPPORTED', message: 'MOCK 环境不支持批量编辑', details: null });
    }
    const { data } = await apiClient.post<BatchWriteResponse>(
      `/tasks/${taskId}/polygons/batch`,
      payload,
    );
    return data;
  },

  /**
   * 仅 Mock 模式可用：在后台模拟其他用户写入，供验证 409 VERSION_CONFLICT 处理链路
   */
  simulateExternalConflict(taskId: string): number {
    if (!USE_MOCK) {
      throw new Error('仅 Mock 演示模式支持模拟并发冲突');
    }
    return mockDb.simulateExternalVersionBump(taskId);
  },
};

export const statsApi = {
  async get(
    taskId: string,
    opts?: { version?: number; bbox?: BBox; ids?: string[] },
  ): Promise<Stats> {
    if (USE_MOCK) {
      return mockDb.getStats(taskId, getCurrentUserOrThrow(), {
        bbox: opts?.bbox,
        ids: opts?.ids,
      });
    }
    const { data } = await apiClient.get<Stats>(`/tasks/${taskId}/stats`, {
      params: {
        version: opts?.version,
        bbox: opts?.bbox ? opts.bbox.join(',') : undefined,
        ids: opts?.ids?.length ? opts.ids.join(',') : undefined,
      },
    });
    return data;
  },
};

export const versionsApi = {
  async list(taskId: string): Promise<{ items: Version[] }> {
    if (USE_MOCK) {
      return mockDb.listVersions(taskId, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.get<{ items: Version[] }>(`/tasks/${taskId}/versions`);
    return data;
  },

  /** 回到某个历史版本：后端会生成一个新版本（不是删历史），所以撤销也是可追溯的。 */
  async restore(
    taskId: string,
    version: number,
    reason: string,
    baseVersion: number,
  ): Promise<{ version: number }> {
    if (USE_MOCK) {
      throw new ApiError(400, {
        code: 'MOCK_UNSUPPORTED',
        message: '演示模式下不支持版本回退',
        details: null,
      });
    }
    const { data } = await apiClient.post<{ version: number }>(
      `/tasks/${taskId}/versions/${version}/restore`,
      { baseVersion, reason },
    );
    return data;
  },
};

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexToKmlAbgr(hex: string, alphaHex = '77'): string {
  const clean = hex.replace('#', '');
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `${alphaHex}${b}${g}${r}`.toLowerCase();
}

function buildMockKml(taskName: string, features: PolygonFeature[]): string {
  const styles = Object.values(LAND_COVER_MAP)
    .map(
      (meta) => `    <Style id="cls_${meta.class_id}">
      <LineStyle><color>${hexToKmlAbgr(meta.borderColor, 'ff')}</color><width>1.6</width></LineStyle>
      <PolyStyle><color>${hexToKmlAbgr(meta.color, '66')}</color></PolyStyle>
    </Style>`,
    )
    .join('\n');

  const placemarks = features
    .map((f) => {
      const meta = LAND_COVER_MAP[f.properties.class_id];
      const rings =
        f.geometry.type === 'Polygon'
          ? [f.geometry.coordinates]
          : f.geometry.coordinates;
      const polygonsXml = rings
        .map((poly) => {
          const outer = poly[0]
            .map(([lng, lat]) => `${lng},${lat},0`)
            .join(' ');
          return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outer}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
        })
        .join('');
      const geomXml = rings.length > 1 ? `<MultiGeometry>${polygonsXml}</MultiGeometry>` : polygonsXml;
      return `    <Placemark>
      <name>${escapeXml(`${meta.label} (${f.id})`)}</name>
      <styleUrl>#cls_${meta.class_id}</styleUrl>
      <ExtendedData>
        <Data name="poly_id"><value>${escapeXml(f.id)}</value></Data>
        <Data name="cls_id"><value>${f.properties.class_id}</value></Data>
        <Data name="cls_name"><value>${escapeXml(meta.label)}</value></Data>
        <Data name="conf"><value>${f.properties.confidence ?? ''}</value></Data>
        <Data name="source"><value>${f.properties.source}</value></Data>
        <Data name="area_m2"><value>${f.properties.area_m2}</value></Data>
      </ExtendedData>
      ${geomXml}
    </Placemark>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(taskName)}</name>
${styles}
${placemarks}
  </Document>
</kml>
`;
}

function parseContentDispositionFilename(header: string | undefined, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return fallback;
    }
  }
  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1] || fallback;
}

export const exportApi = {
  async downloadVector(
    taskId: string,
    opts: { format: ExportFormat; crs?: ExportCrs; version?: number },
  ): Promise<{ blob: Blob; filename: string; isMock: boolean }> {
    const crs: ExportCrs = opts.crs ?? 'EPSG:4326';
    const ext = opts.format === 'geojson' ? 'geojson' : opts.format === 'kml' ? 'kml' : 'zip';

    if (opts.format === 'kml' && crs === 'EPSG:4526') {
      throw new ApiError(422, {
        code: 'VALIDATION_ERROR',
        message: 'KML 格式仅支持 EPSG:4326 (WGS84) 坐标系（契约 §4.7）',
        details: [{ field: 'crs', message: 'KML 仅支持 EPSG:4326' }],
      });
    }

    if (USE_MOCK) {
      const user = getCurrentUserOrThrow();
      const task = await mockDb.getTask(taskId, user);
      const collection = await mockDb.listPolygons(taskId, user);

      if (opts.format === 'shapefile') {
        throw new ApiError(501, {
          code: 'BACKEND_REQUIRED',
          message:
            'Shapefile (.zip) 打包需要后端 GDAL / Fiona 引擎（含 .shp/.shx/.dbf/.prj/.cpg），当前 Mock 模式暂未连接后端服务。',
          details: null,
        });
      }

      if (crs === 'EPSG:4526') {
        throw new ApiError(501, {
          code: 'BACKEND_REQUIRED',
          message:
            'EPSG:4526 (CGCS2000 3度带) 投影转换由后端 pyproj/GDAL 执行；当前 Mock 模式请切换为 EPSG:4326 体验即时导出。',
          details: null,
        });
      }

      const safeName = task.name.replace(/[\\/:*?"<>|]/g, '_');
      const filename = `${safeName}_v${collection.version}.${ext}`;

      if (opts.format === 'geojson') {
        const payload = {
          type: 'FeatureCollection',
          name: task.name,
          crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } },
          features: collection.features.map((f) => ({
            type: 'Feature',
            id: f.id,
            geometry: f.geometry,
            properties: {
              poly_id: f.id,
              cls_id: f.properties.class_id,
              cls_name: LAND_COVER_MAP[f.properties.class_id].label,
              conf: f.properties.confidence,
              source: f.properties.source,
              area_m2: f.properties.area_m2,
            },
          })),
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: 'application/geo+json;charset=utf-8',
        });
        return { blob, filename, isMock: true };
      }

      const kml = buildMockKml(task.name, collection.features);
      const blob = new Blob([kml], {
        type: 'application/vnd.google-earth.kml+xml;charset=utf-8',
      });
      return { blob, filename, isMock: true };
    }

    const res = await apiClient.get<Blob>(`/tasks/${taskId}/export`, {
      params: {
        format: opts.format,
        crs,
        version: opts.version,
      },
      responseType: 'blob',
    });
    const fallback = `task_${taskId}.${ext}`;
    const filename = parseContentDispositionFilename(
      res.headers['content-disposition'] as string | undefined,
      fallback,
    );
    return { blob: res.data, filename, isMock: false };
  },
};

export const usersApi = {
  async list(): Promise<{ items: User[] }> {
    if (USE_MOCK) {
      return mockDb.listUsers(getCurrentUserOrThrow());
    }
    const { data } = await apiClient.get<{ items: User[] }>('/users');
    return data;
  },

  /** [扩展] 任务分配下拉用：活跃成员列表（所有已登录角色可见）。 */
  async pickable(): Promise<UserBrief[]> {
    if (USE_MOCK) {
      return DEMO_USERS.map(({ id, username }) => ({ id, username }));
    }
    const { data } = await apiClient.get<UserBrief[]>('/users/pickable');
    return data;
  },

  async update(
    userId: string,
    payload: { role?: User['role']; is_active?: boolean },
  ): Promise<User> {
    if (USE_MOCK) {
      return mockDb.updateUser(userId, payload, getCurrentUserOrThrow());
    }
    const { data } = await apiClient.patch<User>(`/users/${userId}`, payload);
    return data;
  },
};

/** [扩展] 站内通知（契约 §4.9）：收件箱 + WebSocket 实时通道。 */
export const notificationsApi = {
  async list(): Promise<NotificationItem[]> {
    if (USE_MOCK) {
      return [];
    }
    const { data } = await apiClient.get<NotificationItem[]>('/notifications');
    return data;
  },

  async markRead(id: string): Promise<void> {
    if (USE_MOCK) return;
    await apiClient.post(`/notifications/${id}/read`);
  },

  async markAllRead(): Promise<void> {
    if (USE_MOCK) return;
    await apiClient.post('/notifications/read-all');
  },

  /**
   * 通知长连接：{unread, items}（items 为最近未读）。断开/异常时返回 null，
   * 调用方自行退回 HTTP 轮询。返回的清理函数会先置关闭标记，避免误触发 onFallback。
   */
  connectWs(
    onPayload: (payload: NotificationPayload) => void,
    onFallback: () => void,
  ): (() => void) | null {
    if (USE_MOCK || typeof window === 'undefined') {
      return null;
    }
    const token = getStoredAccessToken();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/v1/ws/notifications${
      token ? `?token=${encodeURIComponent(token)}` : ''
    }`;

    let closed = false;
    try {
      const ws = new WebSocket(wsUrl);
      ws.onmessage = (evt) => {
        try {
          onPayload(JSON.parse(String(evt.data)) as NotificationPayload);
        } catch {
          // 忽略坏消息
        }
      };
      ws.onerror = () => {
        if (!closed) onFallback();
      };
      ws.onclose = () => {
        if (!closed) onFallback();
      };
      return () => {
        closed = true;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      };
    } catch {
      onFallback();
      return null;
    }
  },
};

/** [扩展] 图斑级审核问题（契约 §4.10）。 */
export const issuesApi = {
  async list(
    taskId: string,
    opts?: { status?: string; source?: 'manual' | 'quality_gate'; sort?: 'confidence' },
  ): Promise<ReviewIssue[]> {
    if (USE_MOCK) {
      return [];
    }
    const { data } = await apiClient.get<ReviewIssue[]>(`/tasks/${taskId}/issues`, {
      params: {
        status: opts?.status || undefined,
        source: opts?.source || undefined,
        sort: opts?.sort || undefined,
      },
    });
    return data;
  },

  /** 待处理数按来源拆分：审核队列的 "待处理 (M) / 系统自检 (N)" 两个 tab 各取一个。 */
  async counts(taskId: string): Promise<Record<string, number>> {
    if (USE_MOCK) {
      return {};
    }
    const { data } = await apiClient.get<Record<string, number>>(`/tasks/${taskId}/issues/counts`);
    return data;
  },

  async create(
    taskId: string,
    payload: {
      feature_id?: string | null;
      point: [number, number];
      category: string;
      comment: string;
      blocking?: boolean;
    },
  ): Promise<ReviewIssue> {
    if (USE_MOCK) {
      throw new Error('演示模式不支持审核问题，请连接真实后端');
    }
    const { data } = await apiClient.post<ReviewIssue>(`/tasks/${taskId}/issues`, payload);
    return data;
  },

  async fix(issueId: string, note: string): Promise<ReviewIssue> {
    if (USE_MOCK) {
      throw new Error('演示模式不支持审核问题，请连接真实后端');
    }
    const { data } = await apiClient.post<ReviewIssue>(`/issues/${issueId}/fix`, { note });
    return data;
  },

  async resolve(issueId: string, action: 'confirm' | 'return'): Promise<ReviewIssue> {
    if (USE_MOCK) {
      throw new Error('演示模式不支持审核问题，请连接真实后端');
    }
    const { data } = await apiClient.post<ReviewIssue>(`/issues/${issueId}/resolve`, { action });
    return data;
  },

  async cancel(issueId: string): Promise<ReviewIssue> {
    if (USE_MOCK) {
      throw new Error('演示模式不支持审核问题，请连接真实后端');
    }
    const { data } = await apiClient.post<ReviewIssue>(`/issues/${issueId}/cancel`);
    return data;
  },
};

/**
 * [加固] 审计日志：所有写操作（以及失败请求）都被后端 AuditInterceptor 记一条，
 * 管理员可在此追溯"谁在什么时候改了哪个任务/图斑、改动前后是什么"。
 */
export const auditApi = {
  async list(params: {
    page?: number;
    page_size?: number;
    action?: string;
    actor?: string;
    target_id?: string;
  } = {}): Promise<PaginatedResponse<AuditLogEntry>> {
    if (USE_MOCK) {
      const empty: PaginatedResponse<AuditLogEntry> = {
        items: [],
        total: 0,
        page: params.page ?? 1,
        page_size: params.page_size ?? 20,
      };
      return empty;
    }
    const { data } = await apiClient.get<PaginatedResponse<AuditLogEntry>>('/audit-logs', {
      params: {
        page: params.page ?? 1,
        page_size: params.page_size ?? 20,
        action: params.action || undefined,
        actor: params.actor || undefined,
        target_id: params.target_id || undefined,
      },
    });
    return data;
  },
};

/**
 * [扩展] 基期质量门：在拿这份成果做变化分析之前先自检一遍。
 *
 * <p>为什么只有 POST：结果已经落到 review_issues（source=quality_gate），页面刷新后
 * 走 issuesApi.list(taskId, { source: 'quality_gate' }) 就能拿回来，不需要另存报告。</p>
 */
export const qualityGateApi = {
  async run(taskId: string): Promise<QualityGateReport> {
    if (USE_MOCK) {
      return {
        task_id: taskId,
        version: 1,
        ran_at: new Date().toISOString(),
        summary: {
          severe: 0,
          warning: 0,
          info: 0,
          checked: 4,
          coverage_ratio: 1,
          weighted_confidence: 1,
        },
        findings: [],
        open_by_source: {},
      };
    }
    const { data } = await apiClient.post<QualityGateReport>(`/tasks/${taskId}/quality-gate`, {}, {
      timeout: 120_000,
    });
    return data;
  },
};