import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const server = spawn(process.env.CROWDTURB_PYTHON || 'python', ['-u', '-m', 'http.server', '0',
  '--bind', '127.0.0.1', '--directory', 'apps/web/flow-preview'], {stdio: ['ignore', 'pipe', 'pipe']});
let logs = '', browser;
const stopped = new Promise(resolve => {server.once('close', resolve); server.once('error', resolve);});
server.stderr.on('data', chunk => {logs += chunk;});
try {
  const address = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Preview startup timeout')), 10000);
    server.stdout.on('data', chunk => {
      logs += chunk;
      const port = logs.match(/port (\d+)/)?.[1];
      if (port) {clearTimeout(timeout); resolve(`http://127.0.0.1:${port}`);}
    });
    stopped.then(() => reject(new Error('Preview server stopped')));
  });
  browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome'});
  const errors = [], apiCalls = [];
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}, reducedMotion: 'reduce'});
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => {if (new URL(req.url()).pathname.startsWith('/api/')) apiCalls.push(req.url());});
  await page.goto(address);
  await page.screenshot({path:'output/flow-preview-home.png',fullPage:true});
  await page.getByRole('button', {name: '用商场示例开始'}).click();
  await page.locator('#next').click();
  await page.locator('#people-0').fill('-1');
  await page.locator('#next').isDisabled().then(value => assert.equal(value, true));
  assert.match(await page.locator('#form-errors').innerText(), /0～500 的整数/);
  await page.locator('#people-0').fill('24');
  assert.match(await page.locator('#people-summary').innerText(), /还没有已保存/);
  assert.equal(await page.locator('#next').isDisabled(), true);
  await page.getByRole('button', {name: '恢复 36 + 36 人、60 秒示例'}).click();
  await page.locator('#next').click();
  await page.locator('#load-baseline').click();
  assert.match(await page.locator('.metrics').innerText(), /55\.20 秒[\s\S]*43\.60 秒/);
  await page.locator('#next').click();
  await page.locator('#candidate-changes summary').click();
  await page.locator('[data-width="3.2"]').click();
  assert.match(await page.locator('.not-run').innerText(), /需要加宽 1\.2 米/);
  assert.equal(await page.locator('.compare-table').count(), 0);
  await page.locator('#budget').fill('2');
  await page.locator('#budget').press('Tab');
  assert.match(await page.locator('.not-run').innerText(), /尚无真实结果/);
  await page.locator('[data-width="1"]').click();
  await page.locator('#candidate-changes summary').click();
  assert.match(await page.locator('.compare-table').innerText(), /55\.20 秒[\s\S]*56\.96 秒[\s\S]*晚 1\.76 秒/);
  await page.screenshot({path:'output/flow-preview-comparison.png',fullPage:true});
  await page.locator('#timeline').focus(); await page.locator('#timeline').press('End');
  assert.match(await page.locator('#time-label').innerText(), /60\.00 秒/);
  assert.equal(await page.locator('[data-map] circle').count(), 0);
  await page.locator('#timeline').press('Home');
  assert.equal(await page.locator('[data-map="baseline"] circle').count(), 36);
  await page.getByRole('button', {name: '看看换量尺会怎样'}).click();
  assert.match(await page.locator('#study-result').innerText(), /数值更低/);
  await page.locator('#estimator').selectOption('gaussian-0.6');
  assert.match(await page.locator('#study-result').innerText(), /46\.512[\s\S]*数值更高/);
  await page.locator('#threshold').selectOption('3.0');
  assert.match(await page.locator('#study-result').innerText(), /不等于没有受阻/);
  await page.getByRole('button', {name: '返回当前工作'}).filter({visible: true}).click();
  await page.getByRole('button', {name: '保留原方案', exact: true}).click();
  assert.match(await page.locator('.saved').innerText(), /原方案：楼梯 2 米/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', {name: '下载选择说明'}).click();
  const text = await readFile(await (await download).path(), 'utf8');
  assert.match(text, /不会修改正式工作台/);
  await page.reload();
  await page.getByRole('button', {name: '继续示例进度'}).click();
  assert.match(await page.locator('.saved').innerText(), /原方案：楼梯 2 米/);
  await page.screenshot({path: process.env.CROWDTURB_PREVIEW_CAPTURE || 'output/flow-preview-desktop.png', fullPage: true});
  for (const width of [1024, 390]) {
    const mobileContext = await browser.newContext({viewport: {width, height: 900}, reducedMotion: 'reduce'});
    const mobile = await mobileContext.newPage();
    mobile.on('pageerror', e => errors.push(e.message));
    await mobile.goto(address);
    await mobile.getByRole('button', {name: '用商场示例开始'}).click();
    await mobile.locator('#next').click(); await mobile.locator('#next').click();
    await mobile.locator('#load-baseline').click(); await mobile.locator('#next').click();
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `no horizontal clipping at ${width}`);
    assert.equal(await mobile.evaluate(() => {
      const footer = document.querySelector('#step-footer').getBoundingClientRect();
      const content = document.querySelector('#stage-content').getBoundingClientRect();
      return footer.top >= content.bottom;
    }), true, `footer must not cover results at ${width}`);
    const boxes = await mobile.locator('#step-footer button').evaluateAll(nodes => nodes.map(n => {const r = n.getBoundingClientRect(); return {left:r.left,right:r.right};}));
    assert.ok(boxes.every(b => b.left >= 0 && b.right <= width));
    await mobile.screenshot({path:`output/flow-preview-${width}.png`, fullPage:true});
    await mobileContext.close();
  }
  assert.deepEqual(apiCalls, [], 'the sketch must not invoke production APIs or pretend to simulate');
  assert.deepEqual(errors, []);
  console.log('PASS: five-step sketch, invalid and unsupported input, unrun budgets, exact records, study controls, export/reload and 1440/1024/390 layouts; no production API calls or pageerror');
} catch (error) {console.error(logs); throw error;}
finally {await browser?.close(); server.kill(); await stopped;}
