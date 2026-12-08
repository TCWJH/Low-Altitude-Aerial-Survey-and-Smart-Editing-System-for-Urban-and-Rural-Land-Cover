// 用 Edge 无头模式 + CDP 给地图编辑页截图，人工核对"浮层落点 / 修改草稿面板"。
// 不引入依赖：Node 24 自带 WebSocket。
// 用法：node scripts/screenshot-editor.mjs <taskId>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = 'D:\\PROGRAM\\aic\\course\\.tmp-out';
const PROFILE = 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile';
const PORT = 9333;
const BASE = 'http://127.0.0.1:3000';
const TASK_ID = process.argv[2];
if (!TASK_ID) {
  console.error('usage: node scripts/screenshot-editor.mjs <taskId>');
  process.exit(2);
}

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
  { stdio: 'ignore', detached: false },
);

let ws;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      `evaluate failed: ${result.exceptionDetails.exception?.description ?? 'unknown'}`,
    );
  }
  return result.result?.value;
}

async function navigate(path, waitMs = 3200) {
  await send('Page.navigate', { url: `${BASE}${path}` });
  await sleep(waitMs);
}

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\${name}.png`, Buffer.from(data, 'base64'));
  console.log(`SHOT ${name}`);
}

async function login(username, password, theme) {
  const result = await evaluate(`(async () => {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '${username}', password: '${password}' }),
    });
    const body = await res.json();
    if (!body.access_token) return 'FAIL:' + JSON.stringify(body).slice(0, 160);
    sessionStorage.setItem('lai_lcs_access_token', body.access_token);
    if (body.refresh_token) sessionStorage.setItem('lai_lcs_refresh_token', body.refresh_token);
    sessionStorage.setItem('lai_lcs_session_user', JSON.stringify(body.user));
    localStorage.setItem('lai_lcs_theme_v1', '${theme}');
    return 'OK';
  })()`);
  console.log(`LOGIN ${username}/${theme} -> ${result}`);
}

function clickByText(text) {
  return evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent || '').includes(${JSON.stringify(text)}),
    );
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
}

try {
  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
    } catch {
      /* wait */
    }
    await sleep(250);
  }

  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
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

  await navigate('/login', 2500);
  await login('surveyor1', '123456', 'dark');
  await navigate(`/tasks/${TASK_ID}/edit`, 7000);
  await shot('editor-dark');

  // 选中第一个图斑：面板进入"修改"区
  const selected = await evaluate(`(() => {
    const path = document.querySelector('.leaflet-overlay-pane path.leaflet-interactive');
    if (!path) return 'NO_PATH';
    path.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 800, clientY: 500 }));
    return 'CLICKED_PATH';
  })()`);
  console.log(`SELECT ${selected}`);
  await sleep(1200);
  await shot('editor-selected-dark');

  // 触发一条 toast（批量编辑按钮会推一条操作提示），看落点
  console.log(`BATCH ${await clickByText('批量编辑')}`);
  await sleep(700);
  await shot('editor-toast-dark');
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
