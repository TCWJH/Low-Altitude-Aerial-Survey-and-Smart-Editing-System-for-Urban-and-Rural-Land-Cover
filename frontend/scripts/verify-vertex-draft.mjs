// 验证：拖动顶点后「边界」草稿是否立即出现（不写库），以及保存按钮是否可点。
// 只做草稿态验证，最后点「放弃」，不产生版本。
// 用法：node scripts/verify-vertex-draft.mjs <taskId>
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = 'D:\\PROGRAM\\aic\\course\\.tmp-out';
const PROFILE = 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-vertex';
const PORT = 9335;
const BASE = 'http://127.0.0.1:3000';
const TASK = process.argv[2];

if (!TASK) {
  console.error('usage: node scripts/verify-vertex-draft.mjs <taskId>');
  process.exit(1);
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
const mouse = (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });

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

  await navigate('/login', 1600);
  await evaluate(`(async () => {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'surveyor1', password: '123456' }),
    });
    const body = await res.json();
    sessionStorage.setItem('lai_lcs_access_token', body.access_token);
    sessionStorage.setItem('lai_lcs_refresh_token', body.refresh_token);
    sessionStorage.setItem('lai_lcs_session_user', JSON.stringify(body.user));
    localStorage.setItem('lai_lcs_theme_v1', 'dark');
    return 'OK';
  })()`);

  await navigate(`/tasks/${TASK}/edit`, 5000);

  // 记录所有写请求（非 GET），期望为空。必须在导航之后注入，否则会被页面加载重置。
  await evaluate(`(() => {
    window.__writes = [];
    const original = window.fetch;
    window.fetch = function (input, init) {
      const method = (init && init.method) || (input && input.method) || 'GET';
      if (String(method).toUpperCase() !== 'GET') window.__writes.push(String(input));
      return original.apply(this, arguments);
    };
    return true;
  })()`);

  const picked = await evaluate(`(() => {
    const paths = Array.from(document.querySelectorAll('path.leaflet-interactive'));
    if (!paths.length) return 0;
    // 选面积较小的一块：bounding box 面积最小者，顶点手柄少、拖拽稳定
    const rects = paths.map((p) => p.getBoundingClientRect());
    let best = 0;
    let bestArea = Infinity;
    rects.forEach((r, i) => {
      const area = r.width * r.height;
      if (area > 900 && area < bestArea) { bestArea = area; best = i; }
    });
    const r = rects[best];
    const ev = (type) => paths[best].dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
    }));
    ev('pointerdown'); ev('mousedown'); ev('pointerup'); ev('mouseup'); ev('click');
    return paths.length;
  })()`);
  console.log('PATHS', picked);
  await sleep(800);

  // 打开顶点编辑
  const enabled = await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === '开启');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  console.log('VERTEX_EDIT_BUTTON', enabled);
  await sleep(1200);

  // 找 Geoman 顶点手柄（leaflet-marker-icon），拖第一个 20px
  const handle = await evaluate(`(() => {
    const marks = Array.from(document.querySelectorAll('.leaflet-marker-icon'))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    if (!marks.length) return null;
    const r = marks[0];
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, count: marks.length };
  })()`);
  console.log('MARKERS', JSON.stringify(handle));
  if (!handle) throw new Error('no vertex handles rendered');

  await mouse('mouseMoved', handle.x, handle.y);
  await mouse('mousePressed', handle.x, handle.y);
  for (let i = 1; i <= 6; i += 1) {
    await mouse('mouseMoved', handle.x + i * 3, handle.y + i * 2);
    await sleep(30);
  }
  await mouse('mouseReleased', handle.x + 18, handle.y + 12);
  await sleep(900);

  const state = await evaluate(`(() => {
    const text = document.body.innerText;
    return {
      dirty: text.includes('未保存'),
      boundaryChanged: text.includes('边界 已调整'),
      saveable: Array.from(document.querySelectorAll('button')).some(
        (b) => /保存修改/.test(b.textContent) && !b.disabled,
      ),
      writes: window.__writes,
    };
  })()`);
  console.log('STATE', JSON.stringify(state));

  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\editor-vertex-draft-dark.png`, Buffer.from(data, 'base64'));

  // 放弃草稿，不产生版本
  const discarded = await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === '放弃' && !b.disabled,
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(800);
  const after = await evaluate(`(() => ({ dirty: document.body.innerText.includes('未保存') }))()`);
  console.log('AFTER_DISCARD', JSON.stringify({ ...after, discarded }));

  const ok =
    state.dirty && state.boundaryChanged && state.saveable && state.writes.length === 0 && !after.dirty;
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
