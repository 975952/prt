/** Renders the Codex timeline from synthetic runtime events (running and finished) in light and dark themes. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const publicDir = path.resolve(import.meta.dirname, '../public');
const artifacts = path.resolve(import.meta.dirname, 'artifacts');
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta charset="utf-8">
      <link rel="stylesheet" href="/style.css">
      <style>html,body{height:auto!important;overflow:visible!important}body{margin:0;padding:12px;background:var(--bg);color:var(--fg);font-family:var(--font)} .col{display:grid;grid-template-columns:1fr 1fr;gap:12px}
      .pane{padding:10px;background:var(--bg-elev);border:1px solid var(--border);border-radius:8px} .pane h4{margin:0 0 6px;font-size:12px;color:var(--fg-faint)}</style>
      <div class="col" id="grid"></div>`);
    return;
  }
  const file = path.resolve(publicDir, `.${pathname}`);
  if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'text/javascript; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
});

const t0 = 1_700_000_000_000;
const ev = (seq, type, data, at = seq * 1300) => ({ seq, type, runId: 'run_fixture', at: t0 + at, data });
const running = [
  ev(1, 'plan', { steps: [{ step: '搜索书架中的相关论文', status: 'completed' }, { step: '阅读方法部分', status: 'inProgress' }, { step: '整理回答', status: 'pending' }] }),
  ev(2, 'reasoning', { itemId: 'r1', text: '**Locating the method section**\nThe user asks about the training objective; I should read pages 23–24.' }),
  ev(3, 'progress', { tool: 'prt_search_library_text', status: 'running', itemId: 'c1', args: { query: 'contrastive loss' } }),
  ev(4, 'progress', { tool: 'prt_search_library_text', status: 'completed', itemId: 'c1', args: { query: 'contrastive loss' }, summary: { count: 7, truncated: false } }),
  ev(5, 'progress', { tool: 'prt_search_web', status: 'completed', itemId: 'c2', args: { query: 'InfoNCE derivation' },
    summary: { count: 2, sources: [{ title: 'InfoNCE', url: 'https://example.org/infonce' }, { title: 'Blog', url: 'https://www.blog.example/post' }] } }),
  ev(6, 'progress', { tool: 'prt_read_page_text', status: 'failed', itemId: 'c3', args: { paperId: 'paper_unknown_identifier_0123', pdfPage: 99 }, error: 'page_out_of_range' }),
  ev(7, 'progress', { tool: 'prt_read_pages', status: 'running', itemId: 'c4', args: { paperId: 'paper_alpha', fromPage: 23, toPage: 24 } }),
];
const finished = [
  ...running.slice(0, 6),
  ev(8, 'progress', { tool: 'prt_read_pages', status: 'completed', itemId: 'c4', args: { paperId: 'paper_alpha', fromPage: 23, toPage: 24 },
    summary: { count: 2, truncated: false, pages: [{ paperId: 'paper_alpha', pdfPage: 23 }, { paperId: 'paper_alpha', pdfPage: 24 }] } }, 41000),
  ev(9, 'progress', { tool: 'prt_move_paper', status: 'completed', itemId: 'c5', args: { paperId: 'paper_alpha', folder: '对比学习' }, summary: {} }, 43000),
];

let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const executablePath = [process.env.CHROME, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(file => file && fs.existsSync(file));
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-gpu'], defaultViewport: { width: 900, height: 700 } });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluateOnNewDocument(() => localStorage.setItem('reader.locale', 'zh-CN'));
  // Headless Chrome reports reduced motion, which style.css honours by disabling animations.
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(async ({ running, finished }) => {
    window.__prtPaperTitle = id => id === 'paper_alpha' ? 'Attention Is All You Need' : null;
    const { renderCodexTimeline, toolLabel } = await import('/js/codex-timeline.js');
    const { codexRunError, CODEX_TIMELINE_TYPES } = await import('/js/codex-session.js');
    const grid = document.getElementById('grid');
    const entry = (theme, label) => {
      const pane = document.createElement('div');
      pane.className = 'pane';
      if (theme) pane.dataset.themeScope = theme;
      pane.innerHTML = `<h4>${label}</h4><div class="msg assistant"><div class="role hidden"></div><div class="text">回答正文</div></div>`;
      grid.append(pane);
      return pane.querySelector('.msg');
    };
    const live = entry('', 'running');
    renderCodexTimeline(live, running, { running: true });
    renderCodexTimeline(live, running, { running: true });   // idempotent
    const done = entry('', 'finished (collapsed)');
    renderCodexTimeline(done, finished, { running: false });
    const open = entry('', 'finished (expanded)');
    renderCodexTimeline(open, finished, { running: false });
    open.querySelector('.codex-timeline-toggle').click();
    renderCodexTimeline(open, finished, { running: false });  // re-render keeps expansion
    open.querySelector('details.codex-reasoning > summary').click();
    renderCodexTimeline(open, finished, { running: false });  // re-render keeps reasoning open
    const opened = [];
    document.addEventListener('prt:open-paper-page', event => opened.push(event.detail));
    open.querySelector('.codex-step-page').click();
    const empty = entry('', 'empty');
    const none = renderCodexTimeline(empty, [], { running: false });
    const recovered = entry('', 'recovered');
    const recovery = [{ type: 'thread_recovered', reason: 'active_writer', seq: 1 }];
    renderCodexTimeline(recovered, recovery, { running: true });
    const recoveryLive = recovered.querySelector('.codex-task-status')?.textContent;
    renderCodexTimeline(recovered, recovery, { running: false });
    const recoverySaved = recovered.querySelector('.codex-task-status')?.textContent;
    const text = node => node.textContent.replace(/\s+/g, ' ').trim();
    const labels = node => [...node.querySelectorAll('.codex-step-label')].map(text);
    return {
      recoveryLive, recoverySaved, recoveryTracked: CODEX_TIMELINE_TYPES.has('thread_recovered'),
      recoveredSteps: recovered.querySelectorAll('.codex-step,.codex-timeline-toggle').length,
      errorsByStage: ['thread/resume', 'thread/fork', 'turn/start', '<private>'].map(rpcStage => codexRunError({ error: 'RUNTIME_RPC_FAILED', rpcStage })),
      missing: codexRunError({ error: 'THREAD_NOT_FOUND' }), busy: codexRunError({ error: 'THREAD_IN_USE' }),
      unknown: codexRunError({ error: '<private details>' }),
      liveCount: live.querySelectorAll('.codex-timeline').length,
      liveBeforeBody: live.querySelector('.codex-timeline').nextElementSibling?.className,
      liveLabels: labels(live),
      liveRunning: live.querySelectorAll('.codex-step.is-running').length,
      liveSpinner: getComputedStyle(live.querySelector('.codex-step.is-running .codex-step-icon')).animationName,
      planTitle: text(live.querySelector('.codex-plan-title')),
      planStates: [...live.querySelectorAll('.codex-plan-step')].map(node => node.className.replace('codex-plan-step ', '')),
      reasoningLabel: text(live.querySelector('.codex-reasoning-label')),
      reasoningHead: text(live.querySelector('.codex-reasoning-head')),
      reasoningOpen: live.querySelector('details.codex-reasoning').open,
      failedDetail: text(live.querySelector('.codex-step.is-failed .codex-step-detail')),
      sources: [...live.querySelectorAll('.codex-step-source')].map(node => [node.textContent, node.getAttribute('href')]),
      doneSummary: text(done.querySelector('.codex-timeline-toggle')),
      doneBodyHidden: getComputedStyle(done.querySelector('.codex-timeline-body')).display,
      openBodyShown: getComputedStyle(open.querySelector('.codex-timeline-body')).display,
      openExpanded: open.querySelector('.codex-timeline').dataset.expanded,
      openReasoning: open.querySelector('details.codex-reasoning').open,
      openLabels: labels(open),
      pageButtons: [...open.querySelectorAll('.codex-step-page')].map(text),
      opened,
      emptyRemoved: none === null && !empty.querySelector('.codex-timeline'),
      unknownTool: toolLabel('prt_future_tool', {}),
      shortId: toolLabel('prt_get_outline', { paperId: 'paper_unknown_identifier_0123' }),
    };
  }, { running, finished });

  assert.deepEqual(errors, []);
  assert.equal(result.recoveryLive, '原会话正在使用，Codex 已从其聊天记录继续。');
  assert.equal(result.recoverySaved, result.recoveryLive);
  assert.equal(result.recoveryTracked, true);
  assert.equal(result.recoveredSteps, 0, 'Recovering history must never count as a tool call');
  assert.deepEqual(result.errorsByStage, ['Codex 无法恢复原会话。请重试。', '原会话正在使用，Codex 无法从已有历史继续。请稍后重试。',
    'Codex 未能启动本轮请求。请重试。', 'Codex 运行时请求失败。请重试。']);
  assert.match(result.missing, /找不到原会话/);
  assert.match(result.busy, /另一个 Codex 进程/);
  assert.equal(result.unknown, 'Codex 任务失败，请重试。');
  assert.equal(result.liveCount, 1, 'one timeline container after repeated renders');
  assert.equal(result.liveBeforeBody, 'text', 'timeline sits before the answer body');
  assert.deepEqual(result.liveLabels, [
    '在书架全文中搜索「contrastive loss」',
    '联网搜索「InfoNCE derivation」',
    '读取《paper_unknow…》第 99 页',
    '正在读取《Attention Is All You Need》第 23–24 页…',
  ]);
  assert.equal(result.liveRunning, 1);
  assert.equal(result.liveSpinner, 'codex-timeline-spin');
  assert.equal(result.planTitle, '计划 1/3');
  assert.deepEqual(result.planStates, ['is-completed', 'is-active', 'is-pending']);
  assert.equal(result.reasoningLabel, '思考');
  assert.equal(result.reasoningHead, 'Locating the method section');
  assert.equal(result.reasoningOpen, false, 'reasoning is collapsed by default');
  assert.equal(result.failedDetail, '失败：page_out_of_range');
  assert.deepEqual(result.sources, [['example.org', 'https://example.org/infonce'], ['blog.example', 'https://www.blog.example/post']]);
  assert.match(result.doneSummary, /^已执行 5 步 · 用时 \d+ 秒 ?1 步失败$/);
  assert.equal(result.doneBodyHidden, 'none', 'finished timeline is collapsed to one row');
  assert.equal(result.openBodyShown, 'block');
  assert.equal(result.openExpanded, 'true');
  assert.equal(result.openReasoning, true);
  assert(result.openLabels.includes('将《Attention Is All You Need》移到「对比学习」'));
  assert(result.openLabels.includes('读取《Attention Is All You Need》第 23–24 页'));
  assert.deepEqual(result.pageButtons, ['第23页', '第24页']);
  assert.deepEqual(result.opened, [{ paperId: 'paper_alpha', pdfPage: 23 }]);
  assert.equal(result.emptyRemoved, true);
  assert.equal(result.unknownTool, '调用工具 prt_future_tool');
  assert.equal(result.shortId, '查看《paper_unknow…》的目录');

  // Every declared prt tool (and the planned app tools) has a dedicated label.
  const declared = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../integration/mcp-tools.json'), 'utf8')).map(([name]) => name);
  const planned = ['prt_search_web', 'prt_discover_papers', 'prt_search_library_text', 'prt_search_in_paper', 'prt_read_pages',
    'prt_get_outline', 'prt_get_selection', 'prt_read_memory', 'prt_list_folders', 'prt_create_folder', 'prt_move_paper'];
  const generic = await page.evaluate(async names => {
    const { toolLabel } = await import('/js/codex-timeline.js');
    return names.filter(name => toolLabel(name, { query: 'q', paperId: 'p', pdfPage: 1, path: 'a', folder: 'b', topic: 't' }).startsWith('调用工具'));
  }, [...new Set([...declared, ...planned])]);
  assert.deepEqual(generic, [], 'tools without a human label');

  fs.mkdirSync(artifacts, { recursive: true });
  await page.evaluate(() => { document.querySelector('.pane:last-child')?.remove(); });
  const light = await page.screenshot({ fullPage: true, encoding: 'binary' });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const dark = await page.screenshot({ fullPage: true, encoding: 'binary' });
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
  // One image for review: light on top, dark below.
  await page.setContent(`<body style="margin:0;background:#888"><img src="data:image/png;base64,${Buffer.from(light).toString('base64')}" style="display:block">
    <img src="data:image/png;base64,${Buffer.from(dark).toString('base64')}" style="display:block"></body>`);
  await page.screenshot({ path: path.join(artifacts, 'codex-timeline.png'), fullPage: true });

  // English labels go through the catalogs.
  const english = await browser.newPage();
  await english.evaluateOnNewDocument(() => localStorage.setItem('reader.locale', 'en'));
  await english.goto(`http://127.0.0.1:${server.address().port}/`);
  const en = await english.evaluate(async () => {
    const { toolLabel } = await import('/js/codex-timeline.js');
    return [toolLabel('prt_search_web', { query: 'graphene' }), toolLabel('prt_read_pages', { paperId: 'paper_x', fromPage: 2, toPage: 3 })];
  });
  assert.deepEqual(en, ['Search the web for “graphene”', 'Read page 2–3 of paper_x']);
  console.log('PASS codex timeline: live steps, plan, reasoning, collapsed summary, page events, labels for all tools; screenshot test/artifacts/codex-timeline.png');
} finally {
  await browser?.close();
  server.close();
}
