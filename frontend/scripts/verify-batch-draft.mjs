// 验证：带着未保存的草稿进入批量编辑时，草稿会被放弃（不写库），
// 避免批量提交后旧草稿把批量结果覆盖掉。
// 用法：node scripts/verify-batch-draft.mjs <taskId>
import { launch, login, pickSmallestPolygon, sleep, trackWrites } from './lib/cdp.mjs';

const TASK = process.argv[2];
if (!TASK) {
  console.error('usage: node scripts/verify-batch-draft.mjs <taskId>');
  process.exit(1);
}

const page = await launch({ port: 9336, profile: 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile-batchdraft' });

try {
  await login(page);
  await page.navigate(`/tasks/${TASK}/edit`, 5000);
  await trackWrites(page.evaluate);

  const paths = await pickSmallestPolygon(page.evaluate);
  await sleep(900);

  const changed = await page.evaluate(`(() => {
    const target = Array.from(document.querySelectorAll('button[aria-pressed]')).find(
      (b) => b.getAttribute('aria-pressed') === 'false' && /背景|建筑|道路|水体|裸地|植被|农田/.test(b.textContent),
    );
    if (!target) return 'no-inactive-class-button';
    target.click();
    return 'clicked:' + target.textContent.trim();
  })()`);
  await sleep(600);

  const draft = await page.evaluate(`(() => {
    const text = document.body.innerText;
    return {
      dirty: text.includes('未保存'),
      classChanged: /类别 .+ → /.test(text),
      saveable: Array.from(document.querySelectorAll('button')).some(
        (b) => /保存修改/.test(b.textContent) && !b.disabled,
      ),
      writes: window.__writes,
    };
  })()`);
  console.log('DRAFT', JSON.stringify({ paths, changed, ...draft }));

  const entered = await page.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('header button')).find(
      (b) => b.textContent.includes('批量编辑'),
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(800);

  const after = await page.evaluate(`(() => {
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
  console.log('AFTER_BATCH', JSON.stringify({ entered, ...after }));

  const shot = await page.screenshot('editor-batch-draft-dark.png');
  console.log('SHOT', shot.split('\\').pop());

  const ok = draft.dirty && draft.classChanged && draft.saveable && after.batchMode && !after.dirty && after.writes.length === 0;
  console.log(ok ? 'VERDICT OK' : 'VERDICT FAIL');
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error('ERROR', error);
  process.exitCode = 1;
} finally {
  page.close();
}
