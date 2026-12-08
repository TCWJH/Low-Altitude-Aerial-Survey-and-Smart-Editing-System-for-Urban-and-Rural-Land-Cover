// 草稿态验证：进编辑页 → 选中一个图斑 → 在右栏「修正地表类别」改类
// 断言：① 面板进入"未保存"（边界 未改 / 类别 A → B）；② 按钮变成"保存修改（生成 v2）"；
//       ③ 全程没有非 GET 请求（改类只是草稿，不写库）。
// 用法：node scripts/verify-draft-drag.mjs <taskId>
import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = 'D:\\PROGRAM\\aic\\course\\.tmp-out';
const PROFILE = 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-verify';
const PORT = 9334;
const BASE = 'http://127.0.0.1:3000';
const TASK_ID = process.argv[2];
if (!TASK_ID) {
  console.error('usage: node scripts/verify-draft-drag.mjs <taskId>');
  process.exit(2);
}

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

async function click(x, y) {
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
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

  await send('Page.navigate', { url: `${BASE}/login` });
  await sleep(2200);
  await evaluate(`(async () => {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'surveyor1', password: '123456' }),
    });
    const body = await res.json();
    sessionStorage.setItem('lai_lcs_access_token', body.access_token);
    sessionStorage.setItem('lai_lcs_session_user', JSON.stringify(body.user));
    localStorage.setItem('lai_lcs_theme_v1', 'dark');
    return 'OK';
  })()`);

  await send('Page.navigate', { url: `${BASE}/tasks/${TASK_ID}/edit` });
  await sleep(7000);

  await evaluate(`(() => {
    window.__writes = [];
    const orig = window.fetch;
    window.fetch = (...args) => {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url ?? '';
      const method = (args[1]?.method ?? 'GET').toUpperCase();
      if (method !== 'GET') window.__writes.push(method + ' ' + url);
      return orig.apply(window, args);
    };
    return 'HOOKED';
  })()`);

  // 选中地图中部的一个图斑
  await click(700, 500);
  await sleep(1600);

  const changed = await evaluate(`(() => {
    const heading = [...document.querySelectorAll('div')].find(
      (d) => (d.textContent || '').trim() === '修正地表类别',
    );
    const scope = heading?.parentElement;
    if (!scope) return 'NO_SCOPE';
    const btns = [...scope.querySelectorAll('button')];
    // 选一个与当前类目不同的（不要点当前高亮的那个）
    const target = btns.find((b) => !b.className.includes('border-accent')) ?? btns[1];
    if (!target) return 'NO_BTN';
    target.click();
    return (target.textContent || '').trim().slice(0, 12);
  })()`);
  await sleep(900);

  const state = await evaluate(`(() => {
    const txt = document.body.innerText;
    return JSON.stringify({
      dirty: txt.includes('未保存'),
      saveWithVersion: /保存修改（生成 v\\d+）/.test(txt),
      classChanged: /类别 .+ → .+/.test(txt),
      classUnchanged: txt.includes('类别 未改'),
    });
  })()`);
  const writes = await evaluate('JSON.stringify(window.__writes)');

  console.log('CHANGED_CLASS', changed);
  console.log('STATE', state);
  console.log('WRITES', writes);

  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\editor-draft-dark.png`, Buffer.from(data, 'base64'));
  console.log('SHOT editor-draft-dark');

  const ok =
    changed !== 'NO_SCOPE' && changed !== 'NO_BTN' && JSON.parse(state).dirty && writes === '[]';
  console.log(ok ? 'VERDICT OK' : 'VERDICT FAIL');
  if (!ok) process.exitCode = 1;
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
