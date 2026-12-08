/** Verre sidebar resize responsiveness and interaction state. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { ROOT } from './_env.mjs';
import { stopChild } from './_exe.mjs';

const web = path.join(ROOT, 'vendor/verre/apps/web');
const vite = path.join(web, 'node_modules/vite/bin/vite.js');
const port = 5700 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: web,
  windowsHide: true,
  stdio: 'ignore',
  env: { ...process.env, VITE_MOCK: '1' },
});
let browser;

try {
  let ready = false;
  for (let attempt = 0; attempt < 100 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Vite exited with ${server.exitCode}`);
    try { ready = (await fetch(base)).ok; } catch {}
    if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, 'mock Verre page starts');

  browser = await puppeteer.launch({
    executablePath: process.env.CHROME || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
    pipe: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${base}/new?agent=fake&mock=1&lang=en`, { waitUntil: 'domcontentloaded' });
  const grip = '[data-app-sidebar] [role="separator"]';
  await page.waitForSelector(grip);
  await page.waitForFunction(() => document.querySelector('[data-app-sidebar] .app-sidebar-content'));
  const width = () => page.$eval('[data-app-sidebar]', node => node.getBoundingClientRect().width);
  const savedWidth = () => page.$eval('html', node => parseFloat(getComputedStyle(node).getPropertyValue('--sidebar-width')));
  const startWidth = await width();
  const identity = await page.$eval('[data-app-sidebar] .app-sidebar-content', node => {
    window.__sidebarContent = node;
    window.__sidebarMutations = [];
    new MutationObserver(records => {
      window.__sidebarMutations.push(...records.filter(record => record.type === 'childList').map(record => ({
        target: record.target.nodeName + (record.target instanceof Element ? '.' + record.target.className : ''),
        added: record.addedNodes.length,
        removed: record.removedNodes.length,
      })));
    }).observe(node, { childList: true });
    return true;
  });
  assert.equal(identity, true);

  const point = await page.$eval(grip, node => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  for (let step = 1; step <= 16; step++) {
    await page.mouse.move(point.x + 96 * step / 16, point.y);
    await new Promise(resolve => setTimeout(resolve, 16));
  }
  const during = await page.evaluate(() => ({
    width: document.querySelector('[data-app-sidebar]').getBoundingClientRect().width,
    transition: getComputedStyle(document.querySelector('[data-app-sidebar]')).transitionDuration,
    contentReplaced: document.querySelector('[data-app-sidebar] .app-sidebar-content') !== window.__sidebarContent,
    childMutations: window.__sidebarMutations,
    dragging: document.querySelector('[data-app-sidebar]').closest('.sidebar-dragging') !== null,
  }));
  assert.ok(during.width >= startWidth + 90, 'side panel follows pointer movement');
  assert.equal(during.transition.split(',').every(value => parseFloat(value) === 0), true, 'width easing is suspended while dragging');
  assert.equal(during.contentReplaced, false, 'sidebar React subtree stays mounted while dragging');
  assert.equal(during.childMutations.length, 0, JSON.stringify(during.childMutations));
  assert.equal(during.dragging, true, 'drag styling is active');
  await page.mouse.up();
  assert.ok(Math.abs(await width() - startWidth - 96) <= 2, 'released width is persisted');
  assert.equal(await page.$eval('[data-app-sidebar]', node => node.closest('.sidebar-dragging') === null), true);

  await page.focus(grip);
  await page.keyboard.press('End');
  await page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width')) === 420);
  assert.equal(await savedWidth(), 420, 'End reaches the maximum width');
  await new Promise(resolve => setTimeout(resolve, 250));
  await page.keyboard.press('Home');
  await page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width')) === 200);
  assert.equal(await savedWidth(), 200, 'Home reaches the minimum width');
  await new Promise(resolve => setTimeout(resolve, 250));

  const beforeCancel = await width();
  const cancelPoint = await page.$eval(grip, node => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(cancelPoint.x, cancelPoint.y);
  await page.mouse.down();
  await page.mouse.move(cancelPoint.x + 100, cancelPoint.y, { steps: 5 });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(await width(), beforeCancel, 'blur cancels the drag without saving');
  assert.equal(await page.$eval('[data-app-sidebar]', node => node.closest('.sidebar-dragging') === null), true);

  const collapsePoint = await page.$eval(grip, node => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(collapsePoint.x, collapsePoint.y);
  await page.mouse.down();
  await page.mouse.move(collapsePoint.x - 250, collapsePoint.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[data-app-sidebar]')?.getBoundingClientRect().width === 0);
  assert.equal(await page.$eval('[data-app-sidebar]', node => node.getBoundingClientRect().width), 0, 'dragging past the collapse threshold closes the sidebar');
  await page.click('button[aria-label="Expand sidebar"]');
  await page.waitForFunction(width => Math.abs(document.querySelector('[data-app-sidebar]').getBoundingClientRect().width - width) <= 2, {}, beforeCancel);
  assert.equal(await savedWidth(), 200, 'expanding restores the previous width');
  assert.deepEqual(errors, []);
  console.log('PASS Verre sidebar drag, keyboard resize, cancel, collapse, restore, and row continuity');
} finally {
  await browser?.close();
  await stopChild(server);
}
