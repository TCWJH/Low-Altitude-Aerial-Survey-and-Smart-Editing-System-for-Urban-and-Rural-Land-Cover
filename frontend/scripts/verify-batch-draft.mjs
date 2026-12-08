// 验证：带着未保存的草稿进入批量编辑时，草稿会被放弃（不写库），
// 避免批量提交后旧草稿把批量结果覆盖掉。
// 用法：node scripts/verify-batch-draft.mjs <taskId>
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = 'D:\\PROGRAM\\aic\\course\\.tmp-out';
const PROFILE = 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-batchdraft';
const PORT = 9336;
const BASE = 'http://127.0.0.1:3000';
const TASK = process.argv[2];

if (!TASK) {
  console.error('usage: node scripts/verify-batch-draft.mjs <taskId>');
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

  // 选一个图斑并改类，制造草稿
  await evaluate(`(() => {
    const paths = Array.from(document.querySelectorAll('path.leaflet-interactive'));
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
  await sleep(900);

  const changed = await evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('button[aria-pressed]'));
    const target = buttons.find((b) => b.getAttribute('aria-pressed') === 'false' && /背景|建筑|道路|水体|裸地|植被|农田/.test(b.textContent));
    if (!target) return 'no-inactive-class-button';
    target.click();
    return 'clicked:' + target.textContent.trim();
  })()`);
  await sleep(600);

  const beforeBatch = await evaluate(`(() => {
    const text = document.body.innerText;
    return { dirty: text.includes('未保存'), classChanged: /类别 .+ → /.test(text) };
  })()`);
  console.log('DRAFT', JSON.stringify({ changed, ...beforeBatch }));

  const entered = await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('header button')).find(
      (b) => b.textContent.includes('批量编辑'),
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(800);

  const afterBatch = await evaluate(`(() => {
    const text = document.body.innerText;
    const badge = Array.from(document.querySelectorAll('span')).some(
      (s) => s.textContent.trim() === '未保存',
    );
    return {
      dirty: badge,
      batchMode: text.includes('批量编辑中'),
      toast: text.includes('已放弃未保存的修改'),
      writes: window.__writes,
    };
  })()`);
  console.log('AFTER_BATCH', JSON.stringify({ entered, ...afterBatch }));

  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\editor-batch-draft-dark.png`, Buffer.from(data, 'base64'));

  // 退出批量，避免影响后续截图
  await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === '取消');
    if (btn) btn.click();
    return true;
  })()`);

  const ok = beforeBatch.dirty && afterBatch.batchMode && !afterBatch.dirty && afterBatch.writes.length === 0;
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
