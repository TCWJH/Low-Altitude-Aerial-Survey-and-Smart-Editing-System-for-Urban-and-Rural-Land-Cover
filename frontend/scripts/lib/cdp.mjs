// 无头 Edge + CDP 的最小封装：脚本只写"要验证什么"，不重复连接/登录/截图样板。
// 不在应用运行时里，仅给 frontend/scripts/*.mjs 用。
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
export const OUT_DIR = 'D:\\PROGRAM\\aic\\course\\.tmp-out';
export const BASE_URL = 'http://127.0.0.1:3000';

/**
 * 启动无头 Edge 并连上 CDP。
 * @param {{ port: number, profile: string, outDir?: string, width?: number, height?: number, freshProfile?: boolean }} options
 */
export async function launch({ port, profile, outDir = OUT_DIR, width = 1600, height = 1000, freshProfile = true }) {
  mkdirSync(outDir, { recursive: true });
  if (freshProfile) rmSync(profile, { recursive: true, force: true });

  const edge = spawn(
    EDGE,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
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
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
    }
    return result.result?.value;
  };
  const navigate = async (path, waitMs = 3000) => {
    await send('Page.navigate', { url: `${BASE_URL}${path}` });
    await sleep(waitMs);
  };
  const mouse = (type, x, y, extra = {}) =>
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const screenshot = async (file) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const target = `${outDir}\\${file}`;
    writeFileSync(target, Buffer.from(data, 'base64'));
    return target;
  };
  const close = () => {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    edge.kill();
  };

  try {
    for (let i = 0; i < 60; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break;
      } catch {
        /* still starting */
      }
      await sleep(250);
    }
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(
      (t) => t.type === 'page',
    );
    if (!target) throw new Error('no page target');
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
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  } catch (error) {
    close();
    throw error;
  }

  return { send, evaluate, navigate, mouse, screenshot, close };
}

/**
 * 把登录信息写进 sessionStorage：应用不读 cookie，读的是这三个键 + 主题键。
 * 必须在打开目标页之前执行（导航之后注入会被页面加载重置）。
 */
export async function login({ navigate, evaluate }, username = 'surveyor1', password = '123456', theme = 'dark') {
  await navigate('/login', 1600);
  return evaluate(`(async () => {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '${username}', password: '${password}' }),
    });
    const body = await res.json();
    sessionStorage.setItem('lai_lcs_access_token', body.access_token);
    sessionStorage.setItem('lai_lcs_refresh_token', body.refresh_token);
    sessionStorage.setItem('lai_lcs_session_user', JSON.stringify(body.user));
    localStorage.setItem('lai_lcs_theme_v1', '${theme}');
    return body.user?.role ?? 'unknown';
  })()`);
}

/** 记录所有写请求（非 GET），用于断言"草稿态不写库"。必须在目标页导航之后调用。 */
export async function trackWrites(evaluate) {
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
}

/** 点选叶子里面积最小、但又不至于太小的一块图斑（顶点手柄少、拖拽稳定）。 */
export async function pickSmallestPolygon(evaluate, minArea = 900) {
  return evaluate(`(() => {
    const paths = Array.from(document.querySelectorAll('path.leaflet-interactive'));
    if (!paths.length) return 0;
    const rects = paths.map((p) => p.getBoundingClientRect());
    let best = 0;
    let bestArea = Infinity;
    rects.forEach((r, i) => {
      const area = r.width * r.height;
      if (area > ${minArea} && area < bestArea) { bestArea = area; best = i; }
    });
    const r = rects[best];
    const ev = (type) => paths[best].dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
    }));
    ev('pointerdown'); ev('mousedown'); ev('pointerup'); ev('mouseup'); ev('click');
    return paths.length;
  })()`);
}

export { sleep };
