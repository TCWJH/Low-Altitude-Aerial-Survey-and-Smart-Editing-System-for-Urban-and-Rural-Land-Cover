// 批量给"页面骨架"相关页面截图：登录对应角色 → 打开路由 → 截图。
// 用法：node scripts/screenshot-routes.mjs
import { launch, login, sleep } from './lib/cdp.mjs';

/** 一个稳定的"待审核"任务，用来截审核工作台与流水线 */
const REVIEW_TASK_ID = '525c0420-fdf3-4139-8bca-cc2afb2e2fb1';

const SHOTS = [
  { path: '/tasks', user: 'surveyor1', pass: '123456', name: 'page-tasks-dark' },
  { path: '/tasks', user: 'surveyor1', pass: '123456', name: 'page-tasks-light', theme: 'light' },
  { path: '/trash', user: 'admin', pass: 'admin123', name: 'page-trash-dark' },
  { path: '/trash', user: 'admin', pass: 'admin123', name: 'page-trash-light', theme: 'light' },
  { path: '/deliveries', user: 'surveyor1', pass: '123456', name: 'page-deliveries-dark' },
  { path: '/operations', user: 'surveyor1', pass: '123456', name: 'page-operations-dark' },
  { path: '/board', user: 'surveyor1', pass: '123456', name: 'page-board-dark' },
  { path: '/audit', user: 'admin', pass: 'admin123', name: 'page-audit-dark' },
  { path: '/deliveries', user: 'surveyor1', pass: '123456', name: 'page-deliveries-light', theme: 'light' },
  { path: '/maps', user: 'surveyor1', pass: '123456', name: 'page-maps-dark' },
  { path: '/maps', user: 'surveyor1', pass: '123456', name: 'page-maps-light', theme: 'light' },
  // 统计页用来验证 chartTheme 的 watchTheme 桥：先浅色截一张，再原地切到暗色截一张，
  // 两张图的柱/环/网格应该是不同配色（证明主题切换时 echarts 会重绘）。
  { path: '/stats', user: 'surveyor1', pass: '123456', name: 'page-stats-light', theme: 'light' },
  {
    path: '/stats',
    user: 'surveyor1',
    pass: '123456',
    name: 'page-stats-dark-after-toggle',
    theme: 'light',
    toggleClass: 'dark',
  },
  // 两个工作台页面：审核工作台与流水线（自检卡片）也纳入截图回归
  { path: `/reviews/${REVIEW_TASK_ID}`, user: 'reviewer1', pass: '123456', name: 'review-workspace-dark' },
  { path: `/tasks/${REVIEW_TASK_ID}`, user: 'surveyor1', pass: '123456', name: 'pipeline-gate-dark' },
];

const page = await launch({ port: 9337, profile: 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-routes' });

try {
  let current = null;
  for (const item of SHOTS) {
    const theme = item.theme ?? 'dark';
    const key = `${item.user}/${theme}`;
    if (current !== key) {
      await login(page, item.user, item.pass, theme);
      current = key;
    }
    await page.navigate(item.path, 3400);
    if (item.clickText) {
      const clicked = await page.evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes(${JSON.stringify(item.clickText)}));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (!clicked) throw new Error(`click ${item.clickText} failed on ${item.path}`);
      await sleep(900);
    }
    if (item.toggleClass) {
      // 只切 documentElement 的 class：CSS 变量与 chartTheme 的 MutationObserver 都应立即响应。
      const applied = await page.evaluate(`(() => {
        document.documentElement.classList.add('${item.toggleClass}');
        document.documentElement.style.colorScheme = '${item.toggleClass}';
        return document.documentElement.classList.contains('${item.toggleClass}');
      })()`);
      if (!applied) throw new Error(`toggle ${item.toggleClass} failed on ${item.path}`);
      await sleep(1200);
    }
    const file = await page.screenshot(`${item.name}.png`);
    console.log('SHOT', file.split('\\').pop());
  }
} catch (error) {
  console.error('ERROR', error);
  process.exitCode = 1;
} finally {
  page.close();
}
