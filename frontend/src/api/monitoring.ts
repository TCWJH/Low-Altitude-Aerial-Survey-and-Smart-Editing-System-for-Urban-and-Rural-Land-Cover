import { apiClient } from './client';
import type { LandChangeResult } from './fieldwork';
import type { PaginatedResponse } from '../types/api';

export interface MonitoringCaseSummary {
  id: string;
  title: string;
  baseline_task_id: string;
  baseline_task_name: string;
  comparison_task_id: string;
  comparison_task_name: string;
  baseline_version: number;
  comparison_version: number;
  baseline_scope_revision: number;
  comparison_scope_revision: number;
  min_area_m2: number;
  changed_area_m2: number;
  created_at: string;
  created_by: string | null;
}

export interface MonitoringCase {
  summary: MonitoringCaseSummary;
  result: LandChangeResult;
}

export type MonitoringCaseInput = Pick<MonitoringCaseSummary,
  'title' | 'baseline_task_id' | 'comparison_task_id' | 'baseline_version' | 'comparison_version'
    | 'baseline_scope_revision' | 'comparison_scope_revision' | 'min_area_m2'>;

const path = '/land-changes/cases';
export const monitoring = {
  async list(page: number, pageSize: number) {
    const { data } = await apiClient.get<PaginatedResponse<MonitoringCaseSummary>>(path, {
      params: { page, page_size: pageSize },
    });
    return data;
  },
  async open(id: string) {
    return (await apiClient.get<MonitoringCase>(path + '/' + id)).data;
  },
  async save(body: MonitoringCaseInput) {
    return (await apiClient.post<MonitoringCase>(path, body, { timeout: 90000 })).data;
  },
};
