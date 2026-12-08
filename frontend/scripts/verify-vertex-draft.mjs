// 验证：拖动顶点后「边界」草稿立即出现（不写库），保存按钮可点，放弃后回到干净态。
// 用法：node scripts/verify-vertex-draft.mjs <taskId>
import { launch, login, pickSmallestPolygon, sleep, trackWrites } from './lib/cdp.mjs';

const TASK = process.argv[2];
if (!TASK) {
  console.error('usage: node scripts/verify-vertex-draft.mjs <taskId>');
  process.exit(1);
}

const page = await launch({ port: 9335, profile: 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-vertex' });

try {
  await login(page);
  await page.navigate(`/tasks/${TASK}/edit`, 5000);
  await trackWrites(page.evaluate);

  const paths = await pickSmallestPolygon(page.evaluate);
  console.log('PATHS', paths);
  await sleep(800);

  const enabled = await page.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === '开启');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  console.log('VERTEX_EDIT_BUTTON', enabled);
  await sleep(1200);

  const handle = await page.evaluate(`(() => {
    const marks = Array.from(document.querySelectorAll('.leaflet-marker-icon'))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    if (!marks.length) return null;
    const r = marks[0];
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, count: marks.length };
  })()`);
  console.log('MARKERS', JSON.stringify(handle));
  if (!handle) throw new Error('no vertex handles rendered');

  await page.mouse('mouseMoved', handle.x, handle.y);
  await page.mouse('mousePressed', handle.x, handle.y);
  for (let i = 1; i <= 6; i += 1) {
    await page.mouse('mouseMoved', handle.x + i * 3, handle.y + i * 2);
    await sleep(30);
  }
  await page.mouse('mouseReleased', handle.x + 18, handle.y + 12);
  await sleep(900);

  const state = await page.evaluate(`(() => {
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
  await page.screenshot('editor-vertex-draft-dark.png');

  const discarded = await page.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === '放弃' && !b.disabled,
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(800);
  const after = await page.evaluate(`(() => ({ dirty: document.body.innerText.includes('未保存') }))()`);
  console.log('AFTER_DISCARD', JSON.stringify({ ...after, discarded }));

  const ok =
    state.dirty && state.boundaryChanged && state.saveable && state.writes.length === 0 && !after.dirty;
  console.log(ok ? 'VERDICT OK' : 'VERDICT FAIL');
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error('ERROR', error);
  process.exitCode = 1;
} finally {
  page.close();
}
