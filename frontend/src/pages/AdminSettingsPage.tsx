import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Users } from 'lucide-react';
import { usersApi } from '../api/endpoints';
import { useI18n } from '../i18n/translations';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import { ApiError, type Role, type User } from '../types/api';

const ROLE_OPTIONS: Role[] = ['surveyor', 'reviewer', 'admin'];

function formatDate(iso: string): string {
  return iso.slice(0, 10);
}

export function AdminSettingsPage() {
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((s) => s.user);
  const pushToast = useToastStore((s) => s.push);
  const { lang, roleLabel } = useI18n();
  const isEn = lang === 'en';

  const usersQuery = useQuery({
    queryKey: ['admin-users', currentUser?.id],
    queryFn: () => usersApi.list(),
    enabled: currentUser?.role === 'admin',
  });

  const updateMutation = useMutation({
    mutationFn: (vars: { userId: string; role?: Role; is_active?: boolean }) =>
      usersApi.update(vars.userId, { role: vars.role, is_active: vars.is_active }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      pushToast(
        'success',
        isEn ? 'Account updated' : '账号权限已更新',
        `${updated.display_name ?? updated.username} · ${roleLabel(updated.role)} · ${
          updated.is_active ? (isEn ? 'Active' : '已启用') : isEn ? 'Disabled' : '已停用'
        }`,
      );
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : (err as Error)?.message;
      pushToast('error', isEn ? 'Update failed' : '权限更新失败', msg);
    },
  });

  const users: User[] = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data]);

  const roleCounts = useMemo(() => {
    const counts: Record<Role, number> = { surveyor: 0, reviewer: 0, admin: 0 };
    users.forEach((u) => {
      counts[u.role] += 1;
    });
    return counts;
  }, [users]);

  return (
    <div className="max-w-[1360px] mx-auto px-5 lg:px-8 py-5 space-y-5">
      <div>
        <h1 className="text-[18px] font-semibold tracking-tight text-[#18181B]">
          {isEn ? 'Accounts & Role Governance' : '账号与角色权限管理'}
        </h1>
        <p className="text-xs text-[#71717A] mt-0.5">
          {isEn
            ? 'Assign surveyor, reviewer, and administrator responsibilities across the team (Contract §4.8 GET /users & PATCH /users/{id}).'
            : '维护外业调查员、独立审核员与管理员角色边界及账号启停状态（对接契约 §4.8 GET /users 与 PATCH /users/{id}）。'}
        </p>
      </div>

      {/* Role Responsibility Separation Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-3 border border-[#E4E7EC] rounded bg-white divide-y md:divide-y-0 md:divide-x divide-[#E4E7EC]">
        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#18181B]">{roleLabel('surveyor')}</span>
            <span className="font-mono-tabular text-xs text-[#71717A]">
              {roleCounts.surveyor} {isEn ? 'accounts' : '人'}
            </span>
          </div>
          <p className="text-[11.5px] text-[#52525B] leading-relaxed">
            {isEn
              ? 'Creates survey tasks, batch-imports UAV imagery, runs AI segmentation, edits polygons on satellite basemap, and submits for review.'
              : '负责新建调查任务、批量导入航拍影像、下发模型预测、基于卫星底图修正 7 类多边形并提交审核。'}
          </p>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#18181B]">{roleLabel('reviewer')}</span>
            <span className="font-mono-tabular text-xs text-[#71717A]">
              {roleCounts.reviewer} {isEn ? 'accounts' : '人'}
            </span>
          </div>
          <p className="text-[11.5px] text-[#52525B] leading-relaxed">
            {isEn
              ? 'Read-only satellite map QC, inspects surveyor modification records and low-confidence parcels, issues Approve / Reject verdicts.'
              : '只读核查卫星底图成果，重点追踪调查员修改记录与低置信度图斑，独立签署通过归档或驳回整改意见。'}
          </p>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#18181B]">{roleLabel('admin')}</span>
            <span className="font-mono-tabular text-xs text-[#71717A]">
              {roleCounts.admin} {isEn ? 'accounts' : '人'}
            </span>
          </div>
          <p className="text-[11.5px] text-[#52525B] leading-relaxed">
            {isEn
              ? 'Receives final approved deliverables with complete custody timestamps, exports archived GIS products, and governs team accounts.'
              : '接收终审归档成品与全链路责任档案（调查员/审核员/修改与审核时间），导出归档成果并管理团队账号权限。'}
          </p>
        </div>
      </div>

      {/* User Directory Table */}
      <div className="bg-white border border-[#E4E7EC] rounded overflow-hidden">
        <div className="px-4 py-3 bg-[#FAFAFB] border-b border-[#E4E7EC] flex items-center justify-between">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#18181B]">
            <Users className="w-4 h-4 text-[#1B4965]" />
            <span>{isEn ? 'System Accounts' : '系统成员账号台账'}</span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-[#71717A]">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
            <span>{isEn ? 'Admin-only access' : '仅管理员可变更角色与启停'}</span>
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead>
              <tr className="bg-[#FAFAFB] border-b border-[#E4E7EC] text-[11.5px] font-medium text-[#52525B]">
                <th className="py-2.5 pl-4 pr-3">{isEn ? 'Member' : '成员姓名 / 用户名'}</th>
                <th className="py-2.5 px-3">{isEn ? 'Role Assignment' : '角色分配'}</th>
                <th className="py-2.5 px-3">{isEn ? 'Status' : '账号状态'}</th>
                <th className="py-2.5 px-3">{isEn ? 'Created At' : '创建时间'}</th>
                <th className="py-2.5 pl-3 pr-4 text-right">{isEn ? 'Action' : '操作'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F3F5]">
              {users.map((u) => {
                const isSelf = u.id === currentUser?.id;
                return (
                  <tr key={u.id} className="hover:bg-[#FAFAFB]">
                    <td className="py-3 pl-4 pr-3">
                      <div className="font-medium text-[#18181B]">
                        {u.display_name ?? u.username}
                        {isSelf && (
                          <span className="ml-2 text-[11px] font-mono-tabular text-[#1B4965]">
                            ({isEn ? 'You' : '当前账号'})
                          </span>
                        )}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-[#71717A]">
                        {u.username} · {u.id}
                      </div>
                    </td>

                    <td className="py-3 px-3">
                      <select
                        aria-label={`Role for ${u.username}`}
                        value={u.role}
                        disabled={isSelf || updateMutation.isPending}
                        onChange={(e) =>
                          updateMutation.mutate({
                            userId: u.id,
                            role: e.target.value as Role,
                          })
                        }
                        className="h-7 px-2 text-xs bg-white border border-[#D0D5DD] rounded text-[#18181B] focus:outline-none focus:border-[#1B4965] disabled:opacity-55 cursor-pointer"
                      >
                        {ROLE_OPTIONS.map((r) => (
                          <option key={r} value={r}>
                            {roleLabel(r)}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={`text-xs font-medium ${
                          u.is_active ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {u.is_active ? (isEn ? 'Active' : '正常启用') : isEn ? 'Disabled' : '已停用'}
                      </span>
                    </td>

                    <td className="py-3 px-3 font-mono-tabular text-[#52525B] whitespace-nowrap">
                      {formatDate(u.created_at)}
                    </td>

                    <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={isSelf || updateMutation.isPending}
                        onClick={() =>
                          updateMutation.mutate({
                            userId: u.id,
                            is_active: !u.is_active,
                          })
                        }
                        className="h-7 px-2.5 text-xs border border-[#D0D5DD] rounded text-[#3F3F46] hover:bg-[#F4F5F7] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        title={isSelf ? '不能停用当前登录的自身账号' : undefined}
                      >
                        {u.is_active ? (isEn ? 'Disable' : '停用账号') : isEn ? 'Enable' : '重新启用'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
