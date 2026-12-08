import { useQuery } from '@tanstack/react-query';
import { tasksApi } from '../api/endpoints';
import { useAuthStore } from '../stores/authStore';
import type { Task, TaskListParams } from '../types/api';

export function useFieldTasks(status?: TaskListParams['status'], keyword?: string) {
  const user = useAuthStore((s) => s.user);
  return useQuery({
    queryKey: ['tasks', 'field-modules', user?.id, status, keyword],
    enabled: !!user,
    queryFn: async () => {
      const params = { page: 1, page_size: 100, status, keyword };
      async function all(query: TaskListParams) {
        const first = await tasksApi.list(query);
        const items = [...first.items];
        for (let page = 2; page <= Math.ceil(first.total / 100); page++) {
          const next = await tasksApi.list({ ...query, page });
          items.push(...next.items);
        }
        return items;
      }
      const [own, assigned] = await Promise.all([
        all(params), user?.role === 'surveyor' ? all({ ...params, assigned: true }) : [],
      ]);
      const merged = new Map<string, Task>();
      for (const task of [...own, ...assigned]) merged.set(task.id, task);
      return [...merged.values()];
    },
  });
}

export function saveFieldFile(contents: string, name: string, type: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([contents], { type }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function csvCell(text: string) {
  const safe = /^[\s]*[=+\-@]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}
