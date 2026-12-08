import type { Polygon, MultiPolygon } from 'geojson';

export type UUID = string;
export type ISODateTime = string; // "2026-12-06T14:30:00+08:00"
export type BBox = [number, number, number, number]; // [min_lng, min_lat, max_lng, max_lat]
export type Role = 'surveyor' | 'reviewer' | 'admin';
export type TaskStatus = 'pending' | 'uploading' | 'inferring' | 'reviewing' | 'done' | 'failed';
export type ClassId = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type PolygonSource = 'ai' | 'manual';
export type InferenceStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type VersionChangeType =
  | 'ai_infer'
  | 'create'
  | 'update'
  | 'delete'
  | 'restore'
  | 'submit'
  | 'approve'
  | 'reject';
export type ExportFormat = 'geojson' | 'shapefile' | 'kml';
export type ExportCrs = 'EPSG:4326' | 'EPSG:4526';

export interface ApiErrorDetail {
  field: string;
  message: string;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details: ApiErrorDetail[] | null;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details: ApiErrorDetail[] | null;

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = payload.code;
    this.details = payload.details;
  }
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface UserBrief {
  id: UUID;
  username: string;
}

export interface User extends UserBrief {
  role: Role;
  display_name: string | null;
  is_active: boolean;
  created_at: ISODateTime;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  user: User;
}

export interface ReviewRecord {
  action: 'submit' | 'approve' | 'reject';
  comment: string | null;
  by: UserBrief;
  at: ISODateTime;
}

export interface Task {
  id: UUID;
  name: string;
  description: string | null;
  assignee: string | null;
  deadline: string | null; // "2026-12-31"
  status: TaskStatus;
  owner: UserBrief;
  current_version: number;
  image_count: number;
  bbox: BBox | null;
  last_review: ReviewRecord | null;
  created_at: ISODateTime;
  updated_at: ISODateTime;
  /** [加固] 分配人账号（显示名，真身是 assignee_id） */
  assignee_id?: UUID | null;
  /** [加固] 软删除时间；null 表示不在回收站 */
  deleted_at?: ISODateTime | null;
  /** [加固] 归档时间（已交付成果下架用，不走删除） */
  archived_at?: ISODateTime | null;
}

/** [加固] 回收站条目：任务本体 + 删除审计信息 */
export interface TrashTask {
  task: Task;
  deleted_at: ISODateTime;
  delete_reason: string | null;
  deleted_by: UserBrief | null;
}

/** [加固] 审计日志条目 */
export interface AuditLogEntry {
  id: number;
  at: ISODateTime;
  actor_id: UUID | null;
  actor_username: string | null;
  action: string;
  target_type: string | null;
  target_id: UUID | null;
  status: number | null;
  ip: string | null;
  request_id: string | null;
  detail: unknown;
}

/** [加固] 批量赋类/删除的请求体 */
export interface PolygonBatchRequest {
  base_version: number;
  action: 'classify' | 'delete';
  feature_ids: UUID[];
  class_id?: ClassId;
  reason?: string | null;
}

/** [加固] 批量写入结果（一个版本、处理条数、受影响图斑） */
export interface BatchWriteResponse {
  version: number;
  processed: number;
  affected_ids: UUID[];
  features: PolygonFeature[];
}

export interface CreateTaskRequest {
  name: string;
  description?: string | null;
  assignee?: string | null;
  deadline?: string | null;
}

export interface UpdateTaskRequest {
  name?: string;
  description?: string | null;
  assignee?: string | null;
  deadline?: string | null;
}

export interface TaskListParams {
  page?: number;
  page_size?: number;
  status?: TaskStatus[];
  keyword?: string;
  mine?: boolean;
  sort?: 'created_at_desc' | 'deadline_asc';
  /** [扩展] 只看分配给我的任务 */
  assigned?: boolean;
}

export interface ImageItem {
  id: UUID;
  task_id: UUID;
  filename: string;
  size_bytes: number;
  width: number;
  height: number;
  crs: string;
  resolution_m: number | null;
  bbox: BBox;
  patches_count: number;
  captured_at: ISODateTime | null;
  preview_url: string;
  created_at: ISODateTime;
  /** Optional client-side georeferencing provenance (non-breaking with backend contract) */
  geo_source?: 'geotiff' | 'exif_gps' | 'mock_grid';
  geo_note?: string;
  /** 辐射归一化（后端 /harmonize 写入；历史数据无这些字段，故全部可选） */
  harmonized?: boolean;
  mean_luma?: number | null;
  radiometry_method?: string | null;
  radiometry_reference?: UUID | null;
}

export interface HarmonizeRequest {
  reference_task_id: UUID;
  method: 'histogram_match';
}

export interface HarmonizeResult {
  images: ImageItem[];
  method: string;
  gain: number;
  offset: number;
  reference_task_id: UUID;
  normalized: number;
}

export interface ImageUploadFailure {
  filename: string;
  code: string;
  message: string;
}

export interface ImageUploadResponse {
  uploaded: ImageItem[];
  failed: ImageUploadFailure[];
}

export interface StartInferenceRequest {
  model?: string;
  tta?: boolean;
  image_ids?: UUID[] | null;
}

export interface StartInferenceResponse {
  task_id: UUID;
  inference_ids: UUID[];
  patches_total: number;
}

export interface InferenceModelOption {
  id: string;
  name: string;
  available: boolean;
  reference_url?: string;
}

export interface InferenceModel {
  status: 'ok';
  model_variant: 'hrnet' | 'pixel' | 'mock';
  model_loaded: boolean;
  model: string;
  reference_url?: string;
  default_model_id?: string;
  models?: InferenceModelOption[];
}

export interface Progress {
  task_id: UUID;
  status: InferenceStatus | null;
  percent: number;
  patches_total: number;
  patches_done: number;
  current_image_id: UUID | null;
  current_patch: number | null;
  eta_seconds: number | null;
  error: string | null;
  started_at: ISODateTime | null;
  finished_at: ISODateTime | null;
  images: Array<{
    image_id: UUID;
    inference_id: UUID;
    status: InferenceStatus;
    patches_total: number;
    patches_done: number;
  }>;
}

export interface PolygonProperties {
  id: UUID;
  class_id: ClassId;
  confidence: number | null;
  source: PolygonSource;
  area_m2: number;
  area_mu: number;
  version: number;
  updated_in_version: number;
  modified_by: UserBrief | null;
  modified_at: ISODateTime;
  reason: string | null;
}

export interface PolygonFeature {
  type: 'Feature';
  id: UUID;
  geometry: Polygon | MultiPolygon;
  properties: PolygonProperties;
}

export interface PolygonCollection {
  type: 'FeatureCollection';
  task_id: UUID;
  version: number;
  features: PolygonFeature[];
}

export interface CreatePolygonRequest {
  base_version: number;
  class_id: ClassId;
  geometry: Polygon | MultiPolygon;
  reason?: string | null;
}

export interface UpdatePolygonRequest {
  base_version: number;
  class_id?: ClassId;
  geometry?: Polygon | MultiPolygon;
  reason?: string | null;
}

export interface PolygonWriteResponse {
  version: number;
  feature: PolygonFeature;
  affected_ids: UUID[];
}

export interface PolygonDeleteResponse {
  version: number;
  deleted_id: UUID;
}

export interface Version {
  version: number;
  change_type: VersionChangeType;
  change_log: string | null;
  changed_by: UserBrief | null;
  changed_at: ISODateTime;
  polygon_count: number;
  affected_ids: UUID[];
}

export interface StatsItem {
  class_id: ClassId;
  area_m2: number;
  area_mu: number;
  polygon_count: number;
  ratio: number; // 0-1
}

export interface Stats {
  task_id: UUID;
  version: number;
  scope: 'task' | 'bbox' | 'ids';
  total_area_m2: number;
  total_area_mu: number;
  items: StatsItem[];
}

export interface Report {
  id: UUID;
  task_id: UUID;
  version: number;
  status: 'pending' | 'ready' | 'failed';
  download_url: string | null;
  error: string | null;
  created_at: ISODateTime;
}

/** [扩展] 站内通知（契约 §4.9） */
export type NotificationType = 'assign' | 'approve' | 'reject';

export interface NotificationItem {
  id: UUID;
  task_id: UUID | null;
  type: NotificationType;
  message: string;
  read: boolean;
  created_at: ISODateTime;
}

export interface NotificationPayload {
  unread: number;
  items: NotificationItem[];
}

/** [扩展] 图斑级审核问题（契约 §4.10） */
export type ReviewIssueCategory = 'wrong_class' | 'boundary' | 'missing' | 'extra' | 'other';
export type ReviewIssueStatus = 'open' | 'fixed' | 'resolved' | 'cancelled';

export interface ReviewIssue {
  id: UUID;
  task_id: UUID;
  feature_id: UUID | null;
  point: [number, number];
  version: number;
  category: ReviewIssueCategory;
  comment: string;
  status: ReviewIssueStatus;
  blocking: boolean;
  fix_note: string | null;
  fixed_version: number | null;
  raised_by: UserBrief;
  raised_at: ISODateTime;
  fixed_by: UserBrief | null;
  fixed_at: ISODateTime | null;
  resolved_by: UserBrief | null;
  resolved_at: ISODateTime | null;
  /** manual = 审核员人工提出；quality_gate = 基期自检自动生成（只提示、不阻断） */
  source?: 'manual' | 'quality_gate';
  severity?: 'info' | 'warning' | 'severe';
  rule_code?: string | null;
  /** 锚定图斑的模型置信度（审核队列按它排序，先看最没把握的）；无锚定时为 null */
  confidence?: number | null;
}

/** 基期自检的一条发现（对应后端 QualityFinding） */
export interface QualityFinding {
  rule_code: string;
  severity: 'info' | 'warning' | 'severe';
  description: string;
  metric: number | null;
  feature_id: UUID | null;
  point: [number, number];
  issue_id: UUID | null;
}

export interface QualitySummary {
  severe: number;
  warning: number;
  info: number;
  checked: number;
  coverage_ratio: number;
  weighted_confidence: number;
}

/** POST /tasks/{id}/quality-gate 的返回：跑一次自检的报告 */
export interface QualityGateReport {
  task_id: UUID;
  version: number;
  ran_at: ISODateTime;
  summary: QualitySummary;
  findings: QualityFinding[];
  open_by_source: Record<string, number>;
}
