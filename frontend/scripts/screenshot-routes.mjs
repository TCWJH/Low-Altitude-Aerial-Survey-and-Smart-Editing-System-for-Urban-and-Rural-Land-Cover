// 批量给"页面骨架"相关页面截图：登录对应角色 → 打开路由 → 截深色图。
// 用法：node scripts/screenshot-routes.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = 'D:\\PROGRAM\\aic\\course\\.tmp-out';
const PROFILE = 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-routes';
const PORT = 9337;
const BASE = 'http://127.0.0.1:3000';

const SHOTS = [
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
];

mkdirSync(OUT, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

const edge = spawn(
  EDGE,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--window-size=1600,1000',
    '--hide-scrollbars',
    '--no-first-run',
    '--disable-gpu',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let ws;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'eval');
  return result.result?.value;
};
const navigate = async (path, waitMs = 3000) => {
  await send('Page.navigate', { url: `${BASE}${path}` });
  await sleep(waitMs);
};
const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\${name}.png`, Buffer.from(data, 'base64'));
  console.log(`SHOT ${name}`);
};
const login = async (username, password, theme) => {
  const result = await evaluate(`(async () => {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '${username}', password: '${password}' }),
    });
    const body = await res.json();
    if (!body.access_token) return 'FAIL:' + JSON.stringify(body).slice(0, 120);
    sessionStorage.setItem('lai_lcs_access_token', body.access_token);
    if (body.refresh_token) sessionStorage.setItem('lai_lcs_refresh_token', body.refresh_token);
    sessionStorage.setItem('lai_lcs_session_user', JSON.stringify(body.user));
    localStorage.setItem('lai_lcs_theme_v1', '${theme}');
    return 'OK';
  })()`);
  if (result !== 'OK') throw new Error(`login ${username} failed: ${result}`);
};

try {
  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
    } catch {
      /* wait */
    }
    await sleep(250);
  }
  const target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(
    (t) => t.type === 'page',
  );
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const entry = msg.id ? pending.get(msg.id) : undefined;
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });

  let current = null;
  for (const item of SHOTS) {
    const theme = item.theme ?? 'dark';
    const key = `${item.user}/${theme}`;
    if (current !== key) {
      await navigate('/login', 1600);
      await login(item.user, item.pass, theme);
      current = key;
    }
    await navigate(item.path, 3400);
    if (item.toggleClass) {
      // 只切 documentElement 的 class：CSS 变量与 chartTheme 的 MutationObserver 都应立即响应。
      const applied = await evaluate(`(() => {
        document.documentElement.classList.add('${item.toggleClass}');
        document.documentElement.style.colorScheme = '${item.toggleClass}';
        return document.documentElement.classList.contains('${item.toggleClass}');
      })()`);
      if (!applied) throw new Error(`toggle ${item.toggleClass} failed on ${item.path}`);
      await sleep(1200);
    }
    await shot(item.name);
  }
} catch (error) {
  console.error('ERROR', error);
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  edge.kill();
}
