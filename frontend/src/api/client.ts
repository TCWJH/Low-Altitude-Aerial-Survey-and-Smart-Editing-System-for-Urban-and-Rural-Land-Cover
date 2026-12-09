import axios, { type AxiosError } from 'axios';
import { ApiError, type ApiErrorPayload } from '../types/api';

const TOKEN_KEY = 'lai_lcs_access_token';
const REFRESH_TOKEN_KEY = 'lai_lcs_refresh_token';

export function getStoredAccessToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredTokens(accessToken: string, refreshToken?: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, accessToken);
    if (refreshToken) {
      sessionStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    } else {
      sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    }
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

function tokenBelongsToUser(token: string, userId: string, kind: 'access' | 'refresh'): boolean {
  if (token.startsWith(`mock-${kind}-${userId}-`)) return true;

  const payload = token.split('.')[1];
  if (!payload) return false;
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(base64)) as { sub?: string };
    return claims.sub === userId;
  } catch {
    return false;
  }
}

/** Move a pre-upgrade session into its own tab only when both identities agree. */
export function restoreStoredSession(userId: string): boolean {
  try {
    const current = getStoredAccessToken();
    if (current) return tokenBelongsToUser(current, userId, 'access');

    const legacy = localStorage.getItem(TOKEN_KEY);
    if (!legacy || !tokenBelongsToUser(legacy, userId, 'access')) return false;

    const refresh = localStorage.getItem(REFRESH_TOKEN_KEY);
    const matchingRefresh = refresh && tokenBelongsToUser(refresh, userId, 'refresh');
    setStoredTokens(legacy, matchingRefresh ? refresh : undefined);
    return true;
  } catch {
    return false;
  }
}

export function clearStoredTokens(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(REFRESH_TOKEN_KEY);
  } catch {
    // Ignore
  }
}

export const apiClient = axios.create({
  baseURL: '/api/v1',
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
  },
});

apiClient.interceptors.request.use((config) => {
  const token = getStoredAccessToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError<ApiErrorPayload>) => {
    const status = error.response?.status ?? 500;
    const data = error.response?.data;

    const accessToken = getStoredAccessToken();
    if (status === 401 && accessToken && error.config && !error.config.url?.includes('/auth/') &&
        error.config.headers.Authorization === `Bearer ${accessToken}`) {
      // 只清 token 不够：authStore 里还有 user，页面会停在"有头像、没凭据"的空壳，
      // 每个查询都 401 但菜单照常可点。清掉后回登录页，由用户重新登录。
      clearStoredTokens();
      try {
        sessionStorage.removeItem('lai_lcs_session_user');
      } catch {
        // Ignore
      }
      if (!window.location.pathname.startsWith('/login')) {
        window.location.replace('/login');
      }
    }

    const payload: ApiErrorPayload =
      data && typeof data.code === 'string' && typeof data.message === 'string'
        ? {
            code: data.code,
            message: data.message,
            details: data.details ?? null,
          }
        : {
            code: status === 503 ? 'INFERENCE_UNAVAILABLE' : 'INTERNAL_ERROR',
            message: error.message || '网络请求失败，请检查后端服务状态',
            details: null,
          };

    return Promise.reject(new ApiError(status, payload));
  },
);
