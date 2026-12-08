import { useState, type FormEvent } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, ArrowUpRight, Eye, EyeOff } from 'lucide-react';
import { authApi, USE_MOCK } from '../api/endpoints';
import { DEMO_CREDENTIALS, DEMO_USERS } from '../api/mockServer';
import { LAND_COVER_CLASSES } from '../constants/landCover';
import { useI18n } from '../i18n/translations';
import { ApiError, type ClassId, type Role } from '../types/api';
import { useAuthStore } from '../stores/authStore';
import { useToastStore } from '../stores/toastStore';
import { useUiStore } from '../stores/uiStore';
import { BrandLogo } from '../components/BrandLogo';
import { CartographicCanvas } from '../components/CartographicCanvas';
import { ThemeLangControls } from '../components/ThemeLangControls';

const EASE_EDITORIAL = [0.22, 1, 0.36, 1] as const;
const LOGIN_ROLES: readonly Role[] = ['surveyor', 'reviewer', 'admin'];

const ROLE_BRIEF_ZH: Record<Role, string> = {
  surveyor: '上传航片、运行预测、修正图斑并提交审核',
  reviewer: '检查图斑和修改记录、通过成果或退回整改',
  admin: '查看归档成果与交付记录、管理账号权限',
};

const ROLE_BRIEF_EN: Record<Role, string> = {
  surveyor: 'Upload imagery, run predictions, edit parcels and submit for review',
  reviewer: 'Check parcels and revisions, then approve or return the results',
  admin: 'View archived results and delivery records, and manage account access',
};

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const pushToast = useToastStore((s) => s.push);
  const theme = useUiStore((s) => s.theme);
  const { lang, t, classLabel, roleLabel } = useI18n();
  const isDark = theme === 'dark';

  const fromPath =
    (location.state as { from?: string } | null)?.from &&
    (location.state as { from?: string } | null)?.from !== '/login'
      ? (location.state as { from?: string }).from!
      : '/tasks';

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [roleIntent, setRoleIntent] = useState<Role | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [lockedClassId, setLockedClassId] = useState<ClassId | null>(null);
  const [hoveredLegendClass, setHoveredLegendClass] = useState<ClassId | null>(null);
  const [canvasHoverClass, setCanvasHoverClass] = useState<ClassId | null>(null);

  const effectiveCanvasClass = hoveredLegendClass ?? lockedClassId;
  const activeLegendIndicator = hoveredLegendClass ?? lockedClassId ?? canvasHoverClass;
  const roleBrief = lang === 'en' ? ROLE_BRIEF_EN : ROLE_BRIEF_ZH;

  const loginMutation = useMutation({
    mutationFn: ({ username, password }: { username: string; password: string; intendedRole?: Role | null }) =>
      authApi.login({ username, password }),
    onSuccess: (res, { intendedRole }) => {
      setUser(res.user);
      queryClient.clear();
      if (intendedRole && intendedRole !== res.user.role) {
        pushToast(
          'info',
          lang === 'en' ? 'Signed in with your assigned role' : '已按账号权限登录',
          lang === 'en'
            ? `Your account is assigned the ${roleLabel(res.user.role)} role.`
            : `当前账号的身份为${roleLabel(res.user.role)}。`,
        );
      }
      const target =
        res.user.role === 'admin'
          ? fromPath.startsWith('/archive') || fromPath === '/settings' || fromPath.endsWith('/stats')
            ? fromPath
            : '/archive'
          : res.user.role === 'reviewer'
            ? fromPath.startsWith('/reviews') || fromPath.endsWith('/stats')
              ? fromPath
              : '/reviews'
            : fromPath.startsWith('/tasks') || fromPath.endsWith('/stats')
              ? fromPath
              : '/tasks';
      navigate(target, { replace: true });
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(
          lang === 'en'
            ? 'Sign in failed. Check credentials or network.'
            : '登录失败，请检查账号信息或网络状态',
        );
      }
    },
  });

  const registerMutation = useMutation({
    mutationFn: () =>
      authApi.register({
        username: username.trim(),
        password,
        display_name: displayName.trim() || null,
      }),
    onSuccess: () => {
      pushToast(
        'success',
        lang === 'en' ? 'Account Created' : '注册完成',
        lang === 'en' ? 'Surveyor account created and signing in.' : '已为您创建调查员账号',
      );
      loginMutation.mutate({ username: username.trim(), password });
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(lang === 'en' ? 'Registration failed, please retry.' : '注册失败，请稍后重试');
      }
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!username.trim() || !password) {
      setErrorMsg(lang === 'en' ? 'Enter username and password' : '请输入用户名与密码');
      return;
    }
    if (mode === 'login') {
      loginMutation.mutate({ username: username.trim(), password, intendedRole: roleIntent });
    } else {
      registerMutation.mutate();
    }
  };

  const handleDemoSignIn = (demoUsername: string) => {
    const demoPwd = DEMO_CREDENTIALS[demoUsername] ?? '123456';
    setErrorMsg(null);
    setUsername(demoUsername);
    setPassword(demoPwd);
    loginMutation.mutate({ username: demoUsername, password: demoPwd, intendedRole: roleIntent });
  };

  const busy = loginMutation.isPending || registerMutation.isPending;
  const enterWorkspaceLabel = lang === 'en' ? t('enter_workspace') : '进入工作台';

  return (
    <div
      className={`min-h-screen flex flex-col ${
        isDark ? 'bg-[#0F141C] text-slate-100' : 'bg-[#F4F3EF] text-[#141413]'
      }`}
    >
      {/* Architectural Top Rail */}
      <header
        className={`h-14 border-b backdrop-blur-xs px-6 lg:px-10 flex items-center justify-between gap-6 shrink-0 z-20 ${
          isDark
            ? 'border-slate-800 bg-[#0F141C]/90'
            : 'border-[#DCDAD4] bg-[#F4F3EF]/90'
        }`}
      >
        <BrandLogo size="md" tone={isDark ? 'dark' : 'light'} />

        <div className="flex items-center gap-4 lg:gap-6 text-[11.5px] font-mono-tabular text-[#666560]">
          <span className="hidden sm:inline">EPSG:4326 / 4526</span>
          <span className="hidden md:inline text-[#C9C6BE]" aria-hidden="true">
            /
          </span>
          <span className="hidden md:inline">7-CLASS LAND COVER</span>
          <ThemeLangControls compact />
          {currentUser && (
            <button
              type="button"
              onClick={() =>
                navigate(
                  currentUser.role === 'admin'
                    ? '/archive'
                    : currentUser.role === 'reviewer'
                      ? '/reviews'
                      : '/tasks',
                )
              }
              className={`group inline-flex items-center gap-1.5 font-sans font-medium transition-colors cursor-pointer ${
                isDark
                  ? 'text-slate-100 hover:text-sky-400'
                  : 'text-[#141413] hover:text-[#1B4965]'
              }`}
            >
              <span>
                {t('back_to_workbench')}（{currentUser.display_name ?? currentUser.username}）
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </button>
          )}
        </div>
      </header>

      {/* Main Split Editorial Stage */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-[calc(100vh-3.5rem)]">
        {/* LEFT 7 COLS: Live Interactive Cartographic Drafting Canvas */}
        <section
          className={`lg:col-span-7 relative min-h-[380px] lg:min-h-0 flex flex-col justify-between overflow-hidden border-b lg:border-b-0 lg:border-r ${
            isDark ? 'border-slate-800' : 'border-[#DCDAD4]'
          }`}
        >
          <div className="absolute inset-0">
            <CartographicCanvas
              activeClassId={effectiveCanvasClass}
              onHoverClassChange={setCanvasHoverClass}
              theme={theme}
              lang={lang}
            />
          </div>

          <div className="relative z-10 pointer-events-none px-6 pt-8 lg:px-10 lg:pt-10 max-w-xl">
            <div className="overflow-hidden">
              <motion.h1
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                transition={{ duration: 0.65, ease: EASE_EDITORIAL }}
                className={`text-[clamp(1.75rem,3vw,2.75rem)] font-semibold tracking-[-0.03em] leading-[1.12] ${
                  isDark ? 'text-slate-100' : 'text-[#141413]'
                }`}
              >
                {t('hero_line1')}
              </motion.h1>
            </div>
            <div className="overflow-hidden mt-1">
              <motion.p
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                transition={{ duration: 0.65, delay: 0.08, ease: EASE_EDITORIAL }}
                className={`text-[clamp(1.75rem,3vw,2.75rem)] font-medium tracking-[-0.03em] leading-[1.12] ${
                  isDark ? 'text-slate-400' : 'text-[#666560]'
                }`}
              >
                {t('hero_line2')}
              </motion.p>
            </div>
          </div>

          {/* Bottom Interactive 7-Class Optical Filter Bar */}
          <div className="relative z-10 mt-auto px-6 pb-6 lg:px-10 lg:pb-7">
            <div
              className={`border-t pt-3 flex flex-wrap items-center justify-between gap-3 ${
                isDark ? 'border-slate-700/80' : 'border-[#141413]/15'
              }`}
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {LAND_COVER_CLASSES.map((cls) => {
                  const isHighlighted = activeLegendIndicator === cls.class_id;
                  const isLocked = lockedClassId === cls.class_id;
                  return (
                    <button
                      key={cls.class_id}
                      type="button"
                      onMouseEnter={() => setHoveredLegendClass(cls.class_id)}
                      onMouseLeave={() => setHoveredLegendClass(null)}
                      onClick={() =>
                        setLockedClassId((prev) =>
                          prev === cls.class_id ? null : cls.class_id,
                        )
                      }
                      className={`group inline-flex items-center gap-1.5 text-xs transition-opacity duration-150 cursor-pointer ${
                        activeLegendIndicator !== null && !isHighlighted
                          ? 'opacity-40 hover:opacity-100'
                          : 'opacity-100'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 shrink-0 transition-transform duration-150 group-hover:scale-125"
                        style={{
                          backgroundColor: cls.color,
                          outline: isLocked
                            ? `1.5px solid ${isDark ? '#F1F5F9' : '#141413'}`
                            : 'none',
                          outlineOffset: '1.5px',
                        }}
                      />
                      <span
                        className={`font-mono-tabular text-[10.5px] ${
                          isHighlighted
                            ? isDark
                              ? 'text-slate-100'
                              : 'text-[#141413]'
                            : 'text-[#8C8A83]'
                        }`}
                      >
                        0{cls.class_id}
                      </span>
                      <span
                        className={`${
                          isHighlighted
                            ? isDark
                              ? 'text-slate-100 font-medium'
                              : 'text-[#141413] font-medium'
                            : isDark
                              ? 'text-slate-400'
                              : 'text-[#52514D]'
                        }`}
                      >
                        {classLabel(cls.class_id)}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="text-[11px] font-mono-tabular text-[#7A7872] hidden xl:inline">
                {lockedClassId ? t('canvas_hint_locked') : t('canvas_hint_hover')}
              </span>
            </div>
          </div>
        </section>

        {/* RIGHT 5 COLS: Editorial Architectural Access Column */}
        <section
          className={`lg:col-span-5 px-7 py-10 lg:px-14 lg:py-12 flex flex-col justify-between ${
            isDark ? 'bg-[#141B25]' : 'bg-white'
          }`}
        >
          <div className="w-full max-w-[390px] mx-auto my-auto">
            {/* Shared-Layout Animated Mode Switcher */}
            <div
              className={`flex items-center gap-8 border-b ${
                isDark ? 'border-slate-800' : 'border-[#E7E5DF]'
              }`}
            >
              {(
                [
                  { id: 'login' as const, label: t('tab_login'), index: '01' },
                  { id: 'register' as const, label: t('tab_register'), index: '02' },
                ] as const
              ).map((tab) => {
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setMode(tab.id);
                      setErrorMsg(null);
                    }}
                    className={`relative pb-3 text-[14px] inline-flex items-baseline gap-2 transition-colors cursor-pointer ${
                      active
                        ? isDark
                          ? 'text-slate-100 font-medium'
                          : 'text-[#141413] font-medium'
                        : isDark
                          ? 'text-slate-500 hover:text-slate-200'
                          : 'text-[#8C8A83] hover:text-[#141413]'
                    }`}
                  >
                    <span className="font-mono-tabular text-[11px] opacity-65">{tab.index}</span>
                    <span>{tab.label}</span>
                    {active && (
                      <motion.span
                        layoutId="auth-tab-rule"
                        transition={{ duration: 0.28, ease: EASE_EDITORIAL }}
                        className={`absolute left-0 right-0 bottom-[-1px] h-[2px] ${
                          isDark ? 'bg-sky-400' : 'bg-[#141413]'
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Smooth Animated Form Transition */}
            <AnimatePresence mode="wait" initial={false}>
              <motion.form
                key={mode}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: EASE_EDITORIAL }}
                onSubmit={handleSubmit}
                className="mt-8 space-y-6"
              >
                {errorMsg && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="text-xs text-rose-500 pb-2 border-b border-rose-400/50"
                  >
                    {errorMsg}
                  </motion.div>
                )}

                {mode === 'login' ? (
                  <fieldset aria-describedby="auth-role-hint" className="min-w-0 space-y-2">
                    <legend className={`pb-2 text-xs font-medium ${isDark ? 'text-slate-300' : 'text-[#52514D]'}`}>
                      {lang === 'en' ? 'Preview workspaces (optional)' : '工作台预览（可选）'}
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {LOGIN_ROLES.map((role) => {
                        const selected = roleIntent === role;
                        return (
                          <button
                            key={role}
                            type="button"
                            aria-pressed={selected}
                            disabled={busy}
                            onClick={() => setRoleIntent((previous) => previous === role ? null : role)}
                            className={`min-h-9 flex-1 basis-20 border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 disabled:opacity-60 cursor-pointer ${
                              selected
                                ? isDark
                                  ? 'border-sky-400 bg-sky-950 text-sky-200'
                                  : 'border-[#1B4965] bg-[#EEF5F8] text-[#1B4965]'
                                : isDark
                                  ? 'border-slate-700 text-slate-300 hover:border-slate-400'
                                  : 'border-[#DCDAD4] text-[#52514D] hover:border-[#8C8A83]'
                            }`}
                          >
                            {roleLabel(role)}
                          </button>
                        );
                      })}
                    </div>
                    <p id="auth-role-hint" aria-live="polite" className={`text-xs leading-5 ${isDark ? 'text-slate-400' : 'text-[#666560]'}`}>
                      {roleIntent && `${roleBrief[roleIntent]}${lang === 'en' ? '. ' : '。'}`}
                      {lang === 'en'
                        ? 'Sign-in opens the workspace assigned to your account.'
                        : '登录后自动进入账号权限对应的工作台。'}
                    </p>
                  </fieldset>
                ) : (
                  <p className={`text-xs leading-5 ${isDark ? 'text-slate-400' : 'text-[#666560]'}`}>
                    {lang === 'en'
                      ? 'Registration creates a surveyor account. An administrator can assign other roles in Accounts.'
                      : '注册后可进入调查工作台。审核员和管理员权限由管理员在「账号权限」中分配。'}
                  </p>
                )}

                <div className="relative">
                  <label
                    htmlFor="auth-username"
                    className="block text-[11.5px] font-medium tracking-[0.02em] text-[#666560] mb-1"
                  >
                    {t('username')}
                  </label>
                  <input
                    id="auth-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onFocus={() => setFocusedField('username')}
                    onBlur={() => setFocusedField(null)}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={
                      mode === 'login'
                        ? 'wang_surveyor / admin'
                        : lang === 'en'
                          ? '3–32 letters, digits or _'
                          : '3–32 位字母、数字或下划线'
                    }
                    className={`w-full h-10 bg-transparent text-[14px] leading-normal border-b focus:outline-none ${
                      isDark
                        ? 'text-slate-100 placeholder:text-slate-600 border-slate-700'
                        : 'text-[#141413] placeholder:text-[#B4B2AA] border-[#DCDAD4]'
                    }`}
                  />
                  <span
                    className={`pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] origin-left transition-transform duration-200 ease-out ${
                      isDark ? 'bg-sky-400' : 'bg-[#141413]'
                    }`}
                    style={{ transform: focusedField === 'username' ? 'scaleX(1)' : 'scaleX(0)' }}
                  />
                </div>

                {mode === 'register' && (
                  <div className="relative">
                    <label
                      htmlFor="auth-display-name"
                      className="block text-[11.5px] font-medium tracking-[0.02em] text-[#666560] mb-1"
                    >
                      {t('display_name')}
                    </label>
                    <input
                      id="auth-display-name"
                      type="text"
                      value={displayName}
                      onFocus={() => setFocusedField('displayName')}
                      onBlur={() => setFocusedField(null)}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={lang === 'en' ? 'e.g. Lin Zhiyuan' : '例如：林致远'}
                      className={`w-full h-10 bg-transparent text-[14px] leading-normal border-b focus:outline-none ${
                        isDark
                          ? 'text-slate-100 placeholder:text-slate-600 border-slate-700'
                          : 'text-[#141413] placeholder:text-[#B4B2AA] border-[#DCDAD4]'
                      }`}
                    />
                    <span
                      className={`pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] origin-left transition-transform duration-200 ease-out ${
                        isDark ? 'bg-sky-400' : 'bg-[#141413]'
                      }`}
                      style={{
                        transform: focusedField === 'displayName' ? 'scaleX(1)' : 'scaleX(0)',
                      }}
                    />
                  </div>
                )}

                <div className="relative">
                  <label
                    htmlFor="auth-password"
                    className="block text-[11.5px] font-medium tracking-[0.02em] text-[#666560] mb-1"
                  >
                    {t('password')}
                  </label>
                  <div className="relative flex items-center">
                    <input
                      id="auth-password"
                      type={showPwd ? 'text' : 'password'}
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onFocus={() => setFocusedField('password')}
                      onBlur={() => setFocusedField(null)}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        mode === 'register'
                          ? lang === 'en'
                            ? 'At least 6 characters'
                            : '至少 6 位字符'
                          : lang === 'en'
                            ? 'Enter password'
                            : '输入密码'
                      }
                      className={`w-full h-10 pr-8 bg-transparent text-[14px] leading-normal border-b focus:outline-none ${
                        isDark
                          ? 'text-slate-100 placeholder:text-slate-600 border-slate-700'
                          : 'text-[#141413] placeholder:text-[#B4B2AA] border-[#DCDAD4]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd((v) => !v)}
                      className="absolute right-0 p-1.5 text-[#8C8A83] hover:text-[#141413] transition-colors cursor-pointer"
                      aria-label={showPwd ? 'Hide password' : 'Show password'}
                    >
                      {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <span
                    className={`pointer-events-none absolute left-0 right-0 bottom-0 h-[1.5px] origin-left transition-transform duration-200 ease-out ${
                      isDark ? 'bg-sky-400' : 'bg-[#141413]'
                    }`}
                    style={{ transform: focusedField === 'password' ? 'scaleX(1)' : 'scaleX(0)' }}
                  />
                </div>

                {/* Tactile Curtain-Wipe Primary CTA */}
                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className={`group relative w-full h-11 overflow-hidden text-[13.5px] font-medium tracking-[0.02em] disabled:opacity-50 cursor-pointer ${
                      isDark ? 'bg-sky-500 text-slate-950' : 'bg-[#141413] text-white'
                    }`}
                  >
                    <span
                      className={`absolute inset-0 translate-y-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-y-0 ${
                        isDark ? 'bg-sky-400' : 'bg-[#1B4965]'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="relative z-10 inline-flex items-center justify-center gap-2">
                      <span>
                        {busy
                          ? t('verifying')
                          : mode === 'login'
                            ? enterWorkspaceLabel
                            : t('create_account')}
                      </span>
                      <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-1" />
                    </span>
                  </button>
                </div>
              </motion.form>
            </AnimatePresence>

            {/* Unboxed Editorial Demo Identity Directory */}
            {USE_MOCK && (
              <div
                className={`mt-10 pt-6 border-t ${
                  isDark ? 'border-slate-800' : 'border-[#E7E5DF]'
                }`}
              >
                <div className="flex items-baseline justify-between mb-3">
                  <span
                    className={`text-xs font-medium ${
                      isDark ? 'text-slate-200' : 'text-[#141413]'
                    }`}
                  >
                    {t('demo_access')}
                  </span>
                  <span className="text-[11px] font-mono-tabular text-[#8C8A83]">4 PROFILES</span>
                </div>

                <div
                  className={`divide-y border-t border-b ${
                    isDark
                      ? 'divide-slate-800 border-slate-800'
                      : 'divide-[#ECEAE4] border-[#ECEAE4]'
                  }`}
                >
                  {DEMO_USERS.map((u, idx) => {
                    const isCurrent = currentUser?.id === u.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        disabled={busy}
                        onClick={() => handleDemoSignIn(u.username)}
                        className={`group w-full py-2.5 px-1.5 text-left flex items-center justify-between gap-3 transition-colors duration-150 cursor-pointer ${
                          isDark ? 'hover:bg-slate-800/70' : 'hover:bg-[#F4F3EF]'
                        }`}
                      >
                        <div className="flex items-baseline gap-3 min-w-0">
                          <span className="font-mono-tabular text-[11px] text-[#9E9B93] shrink-0">
                            0{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-baseline gap-2">
                              <span
                                className={`text-[13px] font-medium ${
                                  isDark ? 'text-slate-100' : 'text-[#141413]'
                                }`}
                              >
                                {u.display_name ?? u.username}
                              </span>
                              <span className="text-[11.5px] text-[#666560]">
                                {roleLabel(u.role)}
                              </span>
                              {isCurrent && (
                                <span
                                  className={`text-[10.5px] font-mono-tabular ${
                                    isDark ? 'text-sky-400' : 'text-[#1B4965]'
                                  }`}
                                >
                                  {t('current_badge')}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#8C8A83] truncate mt-0.5">
                              {roleBrief[u.role]}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`font-mono-tabular text-[11px] text-[#8C8A83] transition-colors ${
                              isDark ? 'group-hover:text-slate-100' : 'group-hover:text-[#141413]'
                            }`}
                          >
                            {u.username}
                          </span>
                          <ArrowUpRight
                            className={`w-3.5 h-3.5 text-[#8C8A83] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 ${
                              isDark ? 'group-hover:text-slate-100' : 'group-hover:text-[#141413]'
                            }`}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
