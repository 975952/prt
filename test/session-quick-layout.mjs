/** Concise session switching, real persistence and keyboard access with isolated data. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { ROOT, SANDBOX, assertIsolatedDataDir } from './_env.mjs';
import { stageExe, spawnReader, stopChild } from './_exe.mjs';
const desktop = process.argv.includes('--desktop');
fs.mkdirSync(SANDBOX, { recursive: true });
const scratch = fs.mkdtempSync(path.join(SANDBOX, `session-quick-${desktop ? 'desktop' : 'node'}-`));
const dataDir = assertIsolatedDataDir(path.join(scratch, 'data')), papersDir = path.join(scratch, 'papers');
fs.mkdirSync(dataDir); fs.mkdirSync(papersDir);
const probe = http.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
const base = `http://127.0.0.1:${port}`, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let reader, browser, page, checks = 0;
const errors = [];
const pass = label => { checks++; console.log(`PASS ${label}`); };
try {
  const env = { PORT: String(port), PRT_DATA_DIR: dataDir, PRT_PAPERS_DIR: papersDir,
    PRT_REQUIRE_TOKEN: '0', PRT_DIAGNOSTICS: '1', PRT_QUIET_TOKEN: '1', NO_OPEN: '1' };
  reader = desktop ? spawnReader(stageExe('session-quick').exe, { args: ['--port', String(port)], env })
    : spawn(process.execPath, [path.join(ROOT, 'server.js')], { windowsHide: true, stdio: 'ignore', env: { ...process.env, ...env } });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { try { ready = (await fetch(`${base}/api/health`)).ok; } catch {} if (!ready) await wait(100); }
  assert(ready);
  for (const [sid, title, pinned] of [['first', 'A long discussion about visual token merging and the next experiment to run', true], ['second', 'A shorter discussion', false]]) {
    const response = await fetch(`${base}/api/session?doc=default&sid=${sid}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      title, titleSource: 'user', pinned, updatedAt: Date.now() - 540000, entries: [
        { id: `${sid}-q`, kind: 'user', block: 'chat', text: 'Question', status: 'user' },
        { id: `${sid}-a`, kind: 'assistant', block: 'chat', text: `ANSWER_${sid}`, status: 'complete' }], history: [], ops: [] }) });
    assert(response.ok);
  }
  browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true, args: ['--no-sandbox'], userDataDir: path.join(scratch, 'browser'), defaultViewport: { width: 1440, height: 940 } });
  page = await browser.newPage(); page.on('pageerror', error => errors.push(String(error)));
  await page.evaluateOnNewDocument(() => localStorage.setItem('reader.locale', 'en'));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ctx && !document.documentElement.hasAttribute('data-startup'), { timeout: 30000 });
  // d4c743a retired the #sessBtn quick-switch popover (buildQuick is no longer wired) and
  // f50d602 hides #sessBar in the full workspace. Concise switching now lives in the Alina
  // sidebar's recent-conversation titles; scope conversion lives in the history row's More menu.
  await page.click('#homeAgent');
  const recent = sid => `#agentNavRecent .agent-nav-session[data-agent-session="${sid}"]`;
  await page.waitForSelector(recent('first'), { visible: true });
  const visibleText = await page.$eval('#agentNavRecent', n => n.innerText);
  assert(!/messages|minutes ago|View all conversations|Change conversation scope|ANSWER_/.test(visibleText), visibleText);
  assert.equal(await page.$$eval('#agentNavRecent .agent-nav-session', rows => rows.length), 2);
  assert.equal(await page.$eval(recent('first'), n => n.title), 'A long discussion about visual token merging and the next experiment to run');
  assert(await page.$eval(recent('first'), n => { const css = getComputedStyle(n); return css.whiteSpace === 'nowrap' && css.textOverflow === 'ellipsis' && n.getBoundingClientRect().height < 40; }), 'long titles stay on one truncated line');
  pass('recent conversations show only titles, one line each, without metadata prose');
  await page.click(recent('first'));
  await page.waitForFunction(() => window.__ctx.activeSession === 'first' && document.querySelector('#aiArea').textContent.includes('ANSWER_first'));
  await page.waitForFunction(sel => document.querySelector(sel)?.getAttribute('aria-current') === 'page', {}, recent('first'));
  await page.focus(recent('second')); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__ctx.activeSession === 'second' && document.querySelector('#aiArea').textContent.includes('ANSWER_second')
    && !document.querySelector('#aiArea').textContent.includes('ANSWER_first'));
  pass('pointer and keyboard choose a title and restore the actual independent conversation');
  await page.click('#agentHistory');
  const more = '#sessHistory .sess-hrow[data-sid="second"] .sess-hmore';
  await page.waitForSelector(more, { visible: true });
  await page.focus(more); await page.keyboard.press('ArrowDown');
  await page.waitForSelector('.sess-row-menu', { visible: true });
  assert.equal(await page.evaluate(() => document.activeElement.closest('.sess-row-menu') !== null), true);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.sess-row-menu'));
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('sess-hmore')), true);
  pass('More opens by keyboard and Escape returns focus to its trigger');
  await page.click(more); await page.waitForSelector('.sess-row-menu .move', { visible: true }); await page.click('.sess-row-menu .move');
  await page.waitForSelector('#sessMovePanel', { visible: true });
  await page.click('#sessMoveCancel');
  assert.equal(await page.evaluate(() => window.__ctx.activeSession), 'second');
  pass('scope conversion remains available in More without altering the source on cancel');
  await page.keyboard.press('Escape');
  for (const [width, scale] of [[1440, 1], [900, 1.6], [320, 1], [320, 1.6]]) {
    await page.setViewport({ width, height: 940 });
    await page.evaluate(scale => document.documentElement.style.setProperty('--agent-scale', scale), scale);
    await wait(120);
    const geometry = await page.evaluate(() => {
      const nav = document.getElementById('agentNav'), r = nav.getBoundingClientRect();
      const buttons = [...nav.querySelectorAll('button')].filter(b => b.getClientRects().length);
      return { left: r.left, right: r.right, width: r.width, page: document.documentElement.scrollWidth,
        buttons: buttons.every(b => { const r = b.getBoundingClientRect(); if (r.bottom <= 0 || r.top >= innerHeight) return true;
          const hit = document.elementFromPoint(r.x + r.width / 2, Math.min(r.y + r.height / 2, innerHeight - 1)); return hit === b || b.contains(hit) || !hit; }) };
    });
    assert(geometry.left >= 0 && geometry.right <= width + 1 && geometry.page <= width + 1 && geometry.buttons, JSON.stringify(geometry));
    await page.screenshot({ path: path.join(scratch, `quick-${width}-${scale}.png`) });
    pass(`conversation switcher fits and all controls are reachable at ${width}px / ${scale}`);
  }
  assert.deepEqual(errors, []); pass('no browser errors');
  console.log(`session-quick-layout: ${checks}/${checks}; ${scratch}`);
} catch (error) {
  await page?.screenshot({ path: path.join(scratch, 'failure.png') }).catch(() => {});
  console.error(`Artifacts: ${scratch}`); throw error;
} finally { await browser?.close(); await stopChild(reader); }
