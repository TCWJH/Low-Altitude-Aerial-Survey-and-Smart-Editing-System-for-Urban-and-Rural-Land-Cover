import type { ClassId, Role, Task, TaskStatus, User, VersionChangeType } from '../types/api';

export interface LandCoverClassMeta {
  class_id: ClassId;
  key: string;
  label: string;
  color: string;
  borderColor: string;
}

/**
 * 严格遵循接口契约 §2.3 地表类别字典（class_id 1..7）
 * 0 为 ignore 不落库不显示；8 为 vehicle 预留永不写入
 */
export const LAND_COVER_CLASSES: readonly LandCoverClassMeta[] = [
  { class_id: 1, key: 'background', label: '背景', color: '#D9D9D9', borderColor: '#9E9E9E' },
  { class_id: 2, key: 'building', label: '建筑', color: '#E53935', borderColor: '#B71C1C' },
  { class_id: 3, key: 'road', label: '道路', color: '#757575', borderColor: '#424242' },
  { class_id: 4, key: 'water', label: '水体', color: '#1E88E5', borderColor: '#0D47A1' },
  { class_id: 5, key: 'barren', label: '裸地', color: '#9E9D24', borderColor: '#6B6A12' },
  { class_id: 6, key: 'vegetation', label: '植被', color: '#43A047', borderColor: '#1B5E20' },
  { class_id: 7, key: 'agriculture', label: '农田', color: '#FDD835', borderColor: '#B28900' },
] as const;

export const LAND_COVER_MAP: Record<ClassId, LandCoverClassMeta> = LAND_COVER_CLASSES.reduce(
  (acc, item) => {
    acc[item.class_id] = item;
    return acc;
  },
  {} as Record<ClassId, LandCoverClassMeta>,
);

export const ALL_CLASS_IDS: readonly ClassId[] = [1, 2, 3, 4, 5, 6, 7] as const;

export interface TaskStatusMeta {
  status: TaskStatus;
  label: string;
  glyph: string;
  textClass: string;
  description: string;
}

export const TASK_STATUS_META: Record<TaskStatus, TaskStatusMeta> = {
  pending: {
    status: 'pending',
    label: '待上传',
    glyph: '○',
    textClass: 'text-ink-2',
    description: '刚创建，尚未上传正射影像',
  },
  uploading: {
    status: 'uploading',
    label: '待分析',
    glyph: '◐',
    textClass: 'text-accent-ink',
    description: '已有影像，可继续上传或启动 AI 分割',
  },
  inferring: {
    status: 'inferring',
    label: '分析中',
    glyph: '◔',
    textClass: 'text-warning',
    description: 'AI 切片推理与矢量化进行中',
  },
  reviewing: {
    status: 'reviewing',
    label: '待审核',
    glyph: '●',
    textClass: 'text-accent-ink',
    description: '推理已完成，支持地图修正与审核流转',
  },
  done: {
    status: 'done',
    label: '已完成',
    glyph: '✓',
    textClass: 'text-success',
    description: '审核已通过，成果锁定可统计导出',
  },
  failed: {
    status: 'failed',
    label: '分析失败',
    glyph: '✕',
    textClass: 'text-danger',
    description: 'AI 推理异常，可检查影像后重试',
  },
};

export const TASK_STATUS_ORDER: readonly TaskStatus[] = [
  'pending',
  'uploading',
  'inferring',
  'reviewing',
  'done',
  'failed',
] as const;

export const ROLE_LABELS: Record<Role, string> = {
  surveyor: '调查员',
  reviewer: '审核员',
  admin: '管理员',
};

export const CHANGE_TYPE_LABELS: Record<VersionChangeType, string> = {
  ai_infer: 'AI 推理入库',
  create: '新增地块',
  update: '修改地块',
  delete: '删除地块',
  restore: '版本回退',
  submit: '提交审核',
  approve: '审核通过',
  reject: '审核驳回',
};

/**
 * 权限与状态机显隐规则（严格对照契约 §2.2 与 §6）
 */
export function isTaskOwner(task: Task, user: User | null): boolean {
  if (!user) return false;
  return task.owner.id === user.id;
}

export function isTaskParticipant(task: Task, user: User | null): boolean {
  return user !== null && (isTaskOwner(task, user) || task.assignee === user.username);
}

export function canViewTaskPolygons(task: Task): boolean {
  return task.status === 'reviewing' || task.status === 'done';
}

export function canEditTaskPolygons(task: Task, user: User | null): boolean {
  if (!user) return false;
  if (task.status !== 'reviewing') return false;
  if (user.role !== 'surveyor') return false;
  return isTaskParticipant(task, user);
}

export function canSubmitTaskReview(task: Task, user: User | null): boolean {
  if (!user) return false;
  return task.status === 'reviewing' && user.role === 'surveyor' && isTaskParticipant(task, user);
}

export function canReviewTask(task: Task, user: User | null): boolean {
  if (!user) return false;
  return task.status === 'reviewing' && user.role === 'reviewer';
}

export function canDeleteTask(task: Task, user: User | null): boolean {
  if (!user) return false;
  if (task.status === 'inferring') return false;
  // 已审核通过的任务是交付成果，后端 delete_task 只放行 pending/uploading/reviewing/failed，
  // 这里必须同口径，否则按钮点下去只会收到 422「只能归档」。
  if (task.status === 'done') return false;
  return isTaskOwner(task, user) || user.role === 'admin';
}

export function canStartInference(task: Task): boolean {
  return task.status === 'uploading' || task.status === 'failed';
}
