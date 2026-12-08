import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';
import { apiClient } from './client';
import type { PolygonCollection, Report, Task } from '../types/api';

export type Surface = Polygon | MultiPolygon;
export interface SurveyBoundary {
  revision: number;
  geometry: Surface | null;
  area_m2: number | null;
  updated_at: string | null;
}
export interface SurveyQuality {
  version: number;
  revision: number;
  scope_m2: number;
  covered_m2: number;
  gap_m2: number;
  overlap_m2: number;
  outside_m2: number;
  gaps: Surface | null;
  overlaps: Surface | null;
  outside: Surface | null;
}

export interface ParcelImport {
  version: number;
  accepted: number;
  duplicates: number;
  classes: { class_id: number; count: number }[];
  preview: FeatureCollection<Surface, { class_id: number }> | null;
}

const taskPath = (id: string) => '/tasks/' + id;
export const surveyTools = {
  async startManual(id: string) {
    return (await apiClient.post<Task>(taskPath(id) + '/manual')).data;
  },
  async boundary(id: string) {
    return (await apiClient.get<SurveyBoundary>(taskPath(id) + '/survey-area')).data;
  },
  async saveBoundary(id: string, baseRevision: number, geometry: Surface) {
    return (await apiClient.put<SurveyBoundary>(taskPath(id) + '/survey-area', { base_revision: baseRevision, geometry })).data;
  },
  async quality(id: string, version: number, revision: number) {
    return (await apiClient.get<SurveyQuality>(taskPath(id) + '/survey-area/quality', { params: { version, revision } })).data;
  },
  async snapshot(id: string, version: number) {
    return (await apiClient.get<PolygonCollection>(taskPath(id) + '/versions/' + version)).data;
  },
  async restore(id: string, target: number, base: number, reason: string) {
    return (await apiClient.post<{version: number}>(taskPath(id) + '/versions/' + target + '/restore', { base_version: base, reason })).data;
  },
  async createReport(id: string, version: number, mapSnapshot?: string) {
    return (await apiClient.post<Report>(taskPath(id) + '/report', { version, map_snapshot: mapSnapshot })).data;
  },
  async reportStatus(id: string, reportId: string) {
    return (await apiClient.get<Report>(taskPath(id) + '/report/' + reportId)).data;
  },
  async reportFile(id: string, reportId: string) {
    const { data } = await apiClient.get<Blob>(taskPath(id) + '/report/' + reportId, { params: { download: 1 }, responseType: 'blob' });
    if (!data.type.includes('pdf')) throw new Error('报告文件尚未就绪，请重新生成');
    return data;
  },
  async importParcels(id: string, version: number, file: File, category: number, dryRun: boolean) {
    const form = new FormData();
    form.append('file', file);
    const { data } = await apiClient.post<ParcelImport>(taskPath(id) + '/polygon-import', form, {
      params: { base_version: version, default_class: category, dry_run: dryRun },
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return data;
  },
  async deliveryFile(id: string, version: number) {
    const { data } = await apiClient.get<Blob>(taskPath(id) + '/delivery', {
      params: { version }, responseType: 'blob', timeout: 120000,
    });
    return data;
  },
};
