// 验证：在右栏改类别只产生草稿（不写库），面板出现「未保存 / 保存修改（生成 vN）」。
// 用法：node scripts/verify-draft-drag.mjs <taskId>
import { launch, login, sleep, trackWrites } from './lib/cdp.mjs';

const TASK_ID = process.argv[2];
if (!TASK_ID) {
  console.error('usage: node scripts/verify-draft-drag.mjs <taskId>');
  process.exit(1);
}

const page = await launch({ port: 9334, profile: 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-verify' });

try {
  await login(page);
  await page.navigate(`/tasks/${TASK_ID}/edit`, 7000);
  await trackWrites(page.evaluate);

  // 选中地图中部的一个图斑
  await page.mouse('mousePressed', 700, 500);
  await page.mouse('mouseReleased', 700, 500);
  await sleep(1600);

  const changed = await page.evaluate(`(() => {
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

  const state = JSON.parse(
    await page.evaluate(`(() => {
      const txt = document.body.innerText;
      return JSON.stringify({
        dirty: txt.includes('未保存'),
        saveWithVersion: /保存修改（生成 v\\d+）/.test(txt),
        classChanged: /类别 .+ → .+/.test(txt),
        classUnchanged: txt.includes('类别 未改'),
      });
    })()`),
  );
  const writes = await page.evaluate('window.__writes');

  console.log('CHANGED_CLASS', changed);
  console.log('STATE', JSON.stringify(state));
  console.log('WRITES', JSON.stringify(writes));

  await page.screenshot('editor-draft-dark.png');

  const ok = changed !== 'NO_SCOPE' && changed !== 'NO_BTN' && state.dirty && writes.length === 0;
  console.log(ok ? 'VERDICT OK' : 'VERDICT FAIL');
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error('ERROR', error);
  process.exitCode = 1;
} finally {
  page.close();
}
