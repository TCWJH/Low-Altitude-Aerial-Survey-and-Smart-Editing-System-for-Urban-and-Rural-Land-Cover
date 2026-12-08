import { useCallback } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

/**
 * 任务工作区里"一次写入会让多少东西过期"的统一答案。
 *
 * 以前每个页面各写一份：编辑页失效 8 个 key、流水线页失效另外 8 个，两份还会漂移
 * （新增质量门后只有流水线页的版本跟着变）。这里取并集：失效不存在的 key 是空操作，
 * `invalidateQueries` 也只重取当前挂载的查询，所以并集不会带来额外请求。
 */
export const TASK_WORKSPACE_QUERY_KEYS = [
  'task',
  'tasks',
  'task-polygons',
  'task-stats',
  'task-versions',
  'versions',
  'polygons',
  'stats',
  'images',
  'progress',
  'qualityGate',
] as const;

/** 纯函数版本：给 mutation 回调 / effect 用（不需要 hook 的组件里也能调）。 */
export function invalidateTaskWorkspace(queryClient: QueryClient, taskId: string | undefined): void {
  for (const key of TASK_WORKSPACE_QUERY_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key, taskId] });
  }
  // 列表页/看板用的是不带 taskId 的 ['tasks']，单独失效
  void queryClient.invalidateQueries({ queryKey: ['tasks'] });
}

/** 审核问题的计数与列表总是一起变，单独收口避免只刷一半。 */
export function invalidateTaskIssues(queryClient: QueryClient, taskId: string | undefined): void {
  void queryClient.invalidateQueries({ queryKey: ['issues', taskId] });
  void queryClient.invalidateQueries({ queryKey: ['issueCounts', taskId] });
}

export function useInvalidateTaskWorkspace(taskId: string | undefined) {
  const queryClient = useQueryClient();
  return useCallback(() => invalidateTaskWorkspace(queryClient, taskId), [queryClient, taskId]);
}
