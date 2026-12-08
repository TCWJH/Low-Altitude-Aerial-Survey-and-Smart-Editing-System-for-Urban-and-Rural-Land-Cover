// 用无头 Edge 给地图编辑页截图，人工核对"浮层落点 / 修改草稿面板"。
// 用法：node scripts/screenshot-editor.mjs <taskId>
import { launch, login, sleep } from './lib/cdp.mjs';

const TASK_ID = process.argv[2];
if (!TASK_ID) {
  console.error('usage: node scripts/screenshot-editor.mjs <taskId>');
  process.exit(2);
}

const page = await launch({ port: 9333, profile: 'D:\\PROGRAM\\aic\\course\\.tmp-edge-profile' });

async function clickByText(text) {
  return page.evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent || '').includes(${JSON.stringify(text)}),
    );
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
}

try {
  console.log('LOGIN', await login(page));
  await page.navigate(`/tasks/${TASK_ID}/edit`, 7000);
  await page.screenshot('editor-dark');

  // 选中第一个图斑：面板进入"修改"区
  const selected = await page.evaluate(`(() => {
    const path = document.querySelector('.leaflet-overlay-pane path.leaflet-interactive');
    if (!path) return 'NO_PATH';
    path.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 800, clientY: 500 }));
    return 'CLICKED_PATH';
  })()`);
  console.log('SELECT', selected);
  await sleep(1200);
  await page.screenshot('editor-selected-dark');

  // 触发一条 toast（批量编辑按钮会推一条操作提示），看落点
  console.log('BATCH', await clickByText('批量编辑'));
  await sleep(700);
  await page.screenshot('editor-toast-dark');
} catch (error) {
  console.error('ERROR', error);
  process.exitCode = 1;
} finally {
  page.close();
}
