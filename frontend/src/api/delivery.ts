import { apiClient, clearStoredTokens } from './client';
import { ApiError, type ApiErrorPayload } from '../types/api';

export type PackageMode = 'working_copy' | 'verified';

export interface DeliveryCheck {
  code: string;
  severity: 'blocker' | 'advisory';
}

export interface DeliveryPreflight {
  version: number;
  current_version: number;
  approved: boolean;
  verification_ready: boolean;
  polygon_count: number;
  scope_revision: number;
  unresolved_blocking_issues: number | null;
  unresolved_advisory_issues: number | null;
  pending_field_checks: number | null;
  overdue_field_checks: number | null;
  quality: {
    scope_m2: number;
    covered_m2: number;
    gap_m2: number;
    overlap_m2: number;
    outside_m2: number;
    coverage_percent: number;
  } | null;
  checks: DeliveryCheck[];
}

const path = (taskId: string) => '/tasks/' + taskId + '/delivery';

export const deliveryApi = {
  async preflight(taskId: string, version: number) {
    const { data } = await apiClient.get<DeliveryPreflight>(path(taskId) + '/preflight', {
      params: { version },
      timeout: 120000,
    });
    return data;
  },
  async download(taskId: string, version: number, mode: PackageMode) {
    const response = await apiClient.get<Blob>(path(taskId), {
      params: { version, mode },
      timeout: 120000,
      responseType: 'blob',
      validateStatus: () => true,
    });
    if (response.status === 200 && response.data.type.includes('zip')) return response.data;
    if (response.status === 401) clearStoredTokens();
    let payload: ApiErrorPayload | null = null;
    if (response.data.type.includes('json')) {
      try {
        payload = JSON.parse(await response.data.text());
      } catch {
        // A gateway may return a non-JSON error page.
      }
    }
    throw new ApiError(response.status, {
      code: payload?.code ?? 'DELIVERY_DOWNLOAD_FAILED',
      message: payload?.message ?? '下载失败，请稍后重试',
      details: payload?.details ?? null,
    });
  },
};
