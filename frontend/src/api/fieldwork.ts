import { apiClient } from './client';
import type { Surface } from './surveyTools';
import type { ClassId, UserBrief } from '../types/api';

export interface ChangeTransition {
  from_class: ClassId;
  to_class: ClassId;
  area_m2: number;
  /** 面积加权置信度（两期图斑 confidence 取较小值），历史快照可能没有 */
  confidence?: number;
  /** confidence < 0.5：这条"变化"更像是分类漂移，需要人工复核 */
  low_confidence?: boolean;
}
export interface ChangeRadiometry {
  baseline_mean_luma: number | null;
  comparison_mean_luma: number | null;
  /** 第二期 / 第一期 的平均亮度比，1 附近才可比 */
  gain_ratio: number | null;
  comparable: boolean;
  discount: number;
  method: string;
}
export interface ChangePatch extends ChangeTransition {
  id: number;
  geometry: Surface;
  point: [number, number];
}
export interface LandChangeResult {
  baseline_version: number;
  comparison_version: number;
  baseline_scope_revision: number;
  comparison_scope_revision: number;
  common_area_m2: number;
  unchanged_area_m2: number;
  changed_area_m2: number;
  unclassified_area_m2: number;
  ambiguous_area_m2: number;
  scope: Surface;
  unclassified: Surface | null;
  ambiguous: Surface | null;
  /** Added to new snapshots. Older snapshots only contain off-diagonal transitions. */
  class_matrix?: ChangeTransition[];
  transitions: ChangeTransition[];
  patch_count: number;
  patches: ChangePatch[];
  /** 两期影像辐射可比性（亮度增益比），历史快照没有 */
  radiometry?: ChangeRadiometry;
  /** 全图变化结论的置信度（已按辐射差异打折） */
  change_confidence?: number;
  /** 需要人工注意的说明（亮度/时相/分辨率） */
  warnings?: string[];
}
export interface LandChangeInput {
  baseline_task_id: string;
  comparison_task_id: string;
  baseline_version?: number;
  comparison_version?: number;
  min_area_m2: number;
}

export type FieldStatus = 'pending' | 'confirmed' | 'dismissed';
export type FieldCategory = 'land_change' | 'farmland' | 'water' | 'built_up' | 'other';
export interface FieldDraft {
  title: string;
  point: [number, number];
  category: FieldCategory;
  priority: 'normal' | 'high';
  detail: string;
  task_version?: number;
  assignee_id?: string | null;
  due_date?: string | null;
}
export interface FieldCheck extends FieldDraft {
  id: string;
  task_id: string;
  task_name: string;
  task_version: number;
  status: FieldStatus;
  conclusion: string | null;
  revision: number;
  updated_at: string;
  updated_by: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
  overdue: boolean;
}
export interface FieldEvent {
  revision: number;
  status: FieldStatus;
  conclusion: string | null;
  changed_by: string | null;
  changed_at: string;
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
}

const path = (task: string) => '/tasks/' + task + '/field-checks';
export const fieldwork = {
  async compare(params: LandChangeInput) {
    return (await apiClient.get<LandChangeResult>('/land-changes', { params, timeout: 90000 })).data;
  },
  async list(task: string) {
    return (await apiClient.get<FieldCheck[]>(path(task))).data;
  },
  async assigned() {
    return (await apiClient.get<FieldCheck[]>('/field-dispatch/assigned')).data;
  },
  async surveyors() {
    return (await apiClient.get<UserBrief[]>('/field-dispatch/surveyors')).data;
  },
  async create(task: string, draft: FieldDraft) {
    return (await apiClient.post<FieldCheck>(path(task), draft)).data;
  },
  async update(task: string, item: FieldCheck, status: FieldStatus, conclusion: string) {
    return (await apiClient.patch<FieldCheck>(path(task) + '/' + item.id,
      { base_revision: item.revision, status, conclusion })).data;
  },
  async dispatch(item: Pick<FieldCheck, 'task_id' | 'id' | 'revision'>, assigneeId: string | null, dueDate: string | null) {
    return (await apiClient.patch<FieldCheck>(path(item.task_id) + '/' + item.id + '/dispatch',
      { base_revision: item.revision, assignee_id: assigneeId, due_date: dueDate })).data;
  },
  async history(task: string, id: string) {
    return (await apiClient.get<FieldEvent[]>(path(task) + '/' + id + '/history')).data;
  },
};
