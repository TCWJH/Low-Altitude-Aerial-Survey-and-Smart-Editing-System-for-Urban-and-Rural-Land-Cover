// LAI-LCS 端到端验收（2026-12-08 优化后新增，Node ≥ 18，无需依赖）
// 用法：node tests/e2e-acceptance.mjs [航片绝对路径]
// 默认连 http://127.0.0.1:8000，覆盖：分配通知 / assignee 校验 / pixel 推理 /
// 图斑级审核问题闭环（阻断拦截 → 整改 → 复核 → 通过）。
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.LAILCS_API_BASE ?? 'http://127.0.0.1:8000/api/v1';
const DEFAULT_TIF = path.resolve(process.cwd(), '测试数据/Davis-USGS-NAIP.tif');
const TIF = process.argv[2] ?? DEFAULT_TIF;

const results = [];
function log(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`);
  results.push({ name, ok, extra });
}

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, { method, headers, body });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, text };
}

async function login(username, password) {
  const r = await api('/auth/login', { method: 'POST', body: { username, password } });
  return r.data?.access_token ?? null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // 0. 登录
  const admin = await login('admin', 'admin123');
  const surveyor = await login('surveyor1', '123456');
  const reviewer = await login('reviewer1', '123456');
  log('三角色登录', Boolean(admin && surveyor && reviewer));

  // 1. admin 创建任务并指派 surveyor1（验证分配 + 通知）
  const ts = Date.now();
  const assignTaskName = `分配验收${ts}`;
  let r = await api('/tasks', {
    method: 'POST', token: admin,
    body: { name: assignTaskName, description: 'e2e 分配', assignee: 'surveyor1' },
  });
  const assignTask = r.data;
  log('创建任务并指派 surveyor1', r.status === 201 && assignTask?.assignee === 'surveyor1',
    `status=${r.status} assignee=${assignTask?.assignee}`);

  // 1b. assignee 必须是系统用户
  r = await api('/tasks', {
    method: 'POST', token: admin,
    body: { name: `验收坏${ts}`, assignee: '不存在的人' },
  });
  log('assignee 拒绝不存在的用户(422)', r.status === 422, `status=${r.status} msg=${r.data?.message}`);

  // 2. 分配通知 + 分配给我筛选
  r = await api('/notifications', { token: surveyor });
  const assignNotif = Array.isArray(r.data) && r.data.some(
    (n) => n.type === 'assign' && n.message.includes(assignTaskName));
  log('surveyor1 收到分配通知', Boolean(assignNotif), `count=${r.data?.length}`);
  r = await api('/tasks?assigned=true', { token: surveyor });
  log('「分配给我」筛选生效', Array.isArray(r.data?.items) && r.data.items.some((t) => t.name === assignTaskName),
    `count=${r.data?.items?.length}`);
  r = await api(`/tasks/${assignTask.id}`, { token: surveyor });
  log('被指派的调查员能打开任务详情', r.status === 200 && r.data?.id === assignTask.id);

  // 1c. 同时验证由调查员自己创建的任务。
  const taskName = `主流程验收${ts}`;
  r = await api('/tasks', {
    method: 'POST', token: surveyor,
    body: { name: taskName, description: 'e2e 主流程' },
  });
  const task = r.data;
  log('surveyor1 创建主流程任务', r.status === 201 && task?.status === 'pending',
    `status=${r.status} owner=${task?.owner?.username}`);

  // 3. 用仓库附带的小航片验证上传。Blob 兼容 Node 18。
  const buf = new Blob([fs.readFileSync(TIF)], { type: 'image/tiff' });
  const fd = new FormData();
  fd.append('files', buf, 'Davis-USGS-NAIP.tif');
  const upRes = await fetch(`${BASE}/tasks/${task.id}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${surveyor}` },
    body: fd,
  });
  const upData = await upRes.json();
  log('上传 Davis 航片', upRes.status === 201 && upData?.uploaded?.length > 0,
    `status=${upRes.status} uploaded=${upData?.uploaded?.length} failed=${upData?.failed?.length}`);

  // 4. 开始推理
  r = await api(`/tasks/${task.id}/infer`, { method: 'POST', token: surveyor, body: {} });
  log('开始 pixel 推理', r.status === 200 || r.status === 202,
    `status=${r.status} patches_total=${r.data?.patches_total}`);

  // 5. 等推理完成
  let prog = null;
  for (let i = 0; i < 180; i++) {
    r = await api(`/tasks/${task.id}/progress`, { token: surveyor });
    prog = r.data;
    if (prog?.status === 'succeeded' || prog?.status === 'failed') break;
    await sleep(2000);
  }
  log('推理完成', prog?.status === 'succeeded',
    `status=${prog?.status} patches=${prog?.patches_done}/${prog?.patches_total}`);

  // 6. 分类分布（pixel 应贴合影像：植被/农田为主，不是均匀随机）
  r = await api(`/tasks/${task.id}/stats`, { token: surveyor });
  const items = r.data?.items ?? [];
  const dist = items.map((i) => `c${i.class_id}=${Math.round(i.area_mu)}亩`).join(' ');
  const topShare = items.length ? items[0].ratio : 0;
  log('pixel 分类面积分布', items.length > 0, dist);

  // 7. 提交审核
  r = await api(`/tasks/${task.id}/submit`, { method: 'POST', token: surveyor, body: { comment: '请审核' } });
  log('调查员提交审核', r.status === 200 && r.data?.status === 'reviewing', `status=${r.data?.status}`);

  // 8. 审核员看图斑 + 提图斑级问题
  r = await api(`/tasks/${task.id}/polygons`, { token: reviewer });
  const feats = r.data?.features ?? [];
  log('审核员可见图斑', feats.length > 0, `count=${feats.length}`);
  const feat = feats[0];
  const ring = feat.geometry.coordinates[0][0];
  let lng = 0, lat = 0;
  for (const [x, y] of ring) { lng += x; lat += y; }
  lng /= ring.length; lat /= ring.length;
  r = await api(`/tasks/${task.id}/issues`, {
    method: 'POST', token: reviewer,
    body: { feature_id: feat.id, point: [lng, lat], category: 'wrong_class', comment: '验收：疑似类别有误', blocking: true },
  });
  const issue = r.data;
  log('审核员提图斑级问题(open)', r.status === 200 && issue?.status === 'open',
    `status=${r.status} issue=${issue?.id?.slice(0, 8)}`);

  // 9. 阻断问题未解决 → 不能通过
  r = await api(`/tasks/${task.id}/review`, { method: 'POST', token: reviewer, body: { action: 'approve' } });
  log('阻断问题未清零时 approve 被拒(422)', r.status === 422, `status=${r.status} msg=${r.data?.message}`);

  // 10. 调查员整改
  r = await api(`/tasks/${task.id}/issues`, { token: surveyor });
  log('调查员可见审核问题', Array.isArray(r.data) && r.data.length >= 1, `count=${r.data?.length}`);
  r = await api(`/issues/${issue.id}/fix`, { method: 'POST', token: surveyor, body: { note: '验收：已核实并改正' } });
  log('调查员整改送复核(fixed)', r.status === 200 && r.data?.status === 'fixed', `status=${r.data?.status}`);

  // 11. 审核员确认解决
  r = await api(`/issues/${issue.id}/resolve`, { method: 'POST', token: reviewer, body: { action: 'confirm' } });
  log('审核员确认解决(resolved)', r.status === 200 && r.data?.status === 'resolved', `status=${r.data?.status}`);

  // 12. 再通过
  r = await api(`/tasks/${task.id}/review`, { method: 'POST', token: reviewer, body: { action: 'approve' } });
  log('问题清零后审核通过(done)', r.status === 200 && r.data?.status === 'done', `status=${r.data?.status}`);

  // 13. 通知链
  r = await api('/notifications', { token: surveyor });
  const types = (r.data ?? []).map((n) => n.type).join(',');
  log('调查员通知链(assign/approve)', (r.data ?? []).length >= 2, `types=[${types}]`);
} catch (err) {
  log('脚本异常', false, String(err));
}

const failed = results.filter((x) => !x.ok);
console.log(`\n===== ${results.length - failed.length}/${results.length} 项通过 =====`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(` - ${f.name} (${f.extra})`);
}
process.exit(failed.length ? 1 : 0);
