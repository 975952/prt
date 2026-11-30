/**
 * 引用定位验收（docs/右栏交互增强-设计.md §2/§3）：
 *  - 回答里的 〔p.N‖原文片段〕 渲染成可点页码 + 可见原句（含行内公式）；
 *  - 点击 → 跳到第 N 页 + 高亮该片段（覆盖整句；跨页时后续页也接着高亮）；
 *  - 取消：再点同一个引用 toggle / 点正文任意处 / 翻页 / 切文档；Esc 不再取消（留给全屏）；
 *  - 点答案的页码标签 / 原文引用块也会跳到文中并高亮；
 *  - 找不到片段时退化为纯跳页，不留假激活态；旧格式 〔p.N〕 行为不变。
 *
 *   node test/citation-quote.mjs [--desktop]
 */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { assertIsolatedDataDir, ROOT, SANDBOX } from './_env.mjs';
import { stageExe, spawnReader, stopChild } from './_exe.mjs';

const desktop = process.argv.includes('--desktop');
const scratch = fs.mkdtempSync(path.join(SANDBOX, `citation-${desktop ? 'desktop' : 'node'}-`));
const DATA = path.join(scratch, 'data');
const PAPERS = path.join(scratch, 'papers');
assertIsolatedDataDir(DATA);
fs.mkdirSync(DATA);
fs.mkdirSync(PAPERS);
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'multipage-sample.pdf'), path.join(PAPERS, 'citation-paper.pdf'));
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'cn-sample.pdf'), path.join(PAPERS, 'other-paper.pdf'));

const CHROME = [process.env.CHROME, 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(file => file && fs.existsSync(file));
assert.ok(CHROME, 'a local Chromium browser is available');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (label, ok, detail = '') => {
  checks.push({ label, ok });
  console.log(`${ok ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
};
const watchdog = setTimeout(() => { console.error('测试超时（180s），强制退出'); process.exit(3); }, 180000);
watchdog.unref?.();

async function findPort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

let answerOverride = '';
const upstreamLog = [];
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
    const sys = String(body.messages?.[0]?.content || '');
    upstreamLog.push(sys);
    if (sys.includes('后台学习记忆提取器')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '[]' } }] })); return;
    }
    if (sys.includes('滚动摘要')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '摘要' } }] })); return;
    }
    const answer = answerOverride || '默认回答。';
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    for (const piece of (answer.match(/[\s\S]{1,40}/g) || [])) {
      if (res.destroyed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    }
    if (!res.destroyed && !res.writableEnded) { res.write('data: [DONE]\n\n'); res.end(); }
  });
});

let reader = null;
let browser = null;
try {
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const aiPort = upstream.address().port;
  const readerPort = await findPort();
  reader = desktop ? spawnReader(stageExe('citation-quote').exe, { args: ['--port', String(readerPort)],
    env: { PORT: String(readerPort), PRT_DATA_DIR: DATA, PRT_PAPERS_DIR: PAPERS,
      NO_OPEN: '1', PRT_REQUIRE_TOKEN: '0', PRT_DIAGNOSTICS: '1' } }) : spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env, PORT: String(readerPort), PRT_DATA_DIR: DATA, PRT_PAPERS_DIR: PAPERS,
      NO_OPEN: '1', PRT_REQUIRE_TOKEN: '0', PRT_DIAGNOSTICS: '1',
    },
    stdio: 'ignore',
  });
  const BASE = `http://127.0.0.1:${readerPort}`;
  let ready = false;
  for (let i = 0; i < 100 && !ready; i += 1) {
    await wait(100);
    try { ready = (await fetch(`${BASE}/api/health`)).ok; } catch { /* wait */ }
  }
  check('隔离服务启动', ready);
  if (!ready) throw new Error('isolated server failed to start');
  for (const asset of ['js/app.js', 'js/citation-display.js', 'citations.css']) {
    assert.equal(await fetch(`${BASE}/${asset}`).then(response => response.text()), fs.readFileSync(path.join(ROOT, 'public', asset), 'utf8'), `${asset}: current embedded asset`);
  }
  await fetch(`${BASE}/api/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseURL: `http://127.0.0.1:${aiPort}/v1`, model: 'cite-mock', apiKey: 'cite-key' }),
  });

  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'shell',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1500, height: 950 },
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  const openDoc = async (name) => {
    await page.goto(`${BASE}/?open=${encodeURIComponent(name)}&topbar=static`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__state?.doc && window.__viewer?.numPages > 0, { timeout: 40000 });
    await wait(700);
  };
  const state = () => page.evaluate(() => ({
    page: window.__viewer.current,
    hits: document.querySelectorAll('.quote-hit').length,
    active: document.querySelectorAll('.page-ref.quote-ref.active').length,
    quote: window.__ctx.quoteState,
  }));
  const ask = async (question) => {
    const before = await page.$$eval('#aiArea .msg.assistant', nodes => Math.max(0,
      ...nodes.map(node => Number(node.dataset.seq) || 0)));
    await page.evaluate(() => {
      const input = document.querySelector('#chatInput');
      input.value = '引用测试';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#sendBtn');
    await page.waitForFunction(previous => [...document.querySelectorAll('#aiArea .msg.assistant')]
      .some(node => (Number(node.dataset.seq) || 0) > previous), { timeout: 30000 }, before);
    await page.waitForFunction(previous => {
      const row = [...document.querySelectorAll('#aiArea .msg.assistant')]
        .find(node => (Number(node.dataset.seq) || 0) > previous);
      return row?.__sessionRecord?.status && row.__sessionRecord.status !== 'pending';
    }, { timeout: 30000 }, before);
    const result = await page.evaluate(previous => {
      const row = [...document.querySelectorAll('#aiArea .msg.assistant')]
        .find(node => (Number(node.dataset.seq) || 0) > previous);
      return { status: row?.__sessionRecord?.status || '', text: row?.querySelector('.text')?.textContent || '' };
    }, before);
    if (result.status !== 'complete') {
      throw new Error(`answer did not complete (${result.status || 'missing status'}): ${result.text.slice(0, 120)}`);
    }
  };
  const clickQuoteRef = async (pageNum = null) => {
    await page.evaluate((p) => {
      const list = [...document.querySelectorAll('.page-ref.quote-ref')];
      const btn = p != null ? list.find((b) => b.dataset.page === String(p)) : list.at(-1);
      btn?.click();
    }, pageNum);
    await wait(700);
  };

  await openDoc('citation-paper.pdf');
  await page.evaluate(() => {
    window.__ctx.setPanelVisible('chat', true);
    window.__ctx.setScopeRange('paper');
    window.__ctx.setAgentRead(false);
  });
  await wait(400);

  /* ── 准备：取第 5 页真实原文片段 ── */
  const snippet = await page.evaluate(async () => {
    const text = (await window.__viewer.getPageText(5)).replace(/\s+/g, ' ').trim();
    return text.slice(0, 70);
  });
  check('拿到第 5 页原文片段用于引用', !!snippet && snippet.length > 20, snippet.slice(0, 40));

  /* ── 1. 渲染：〔p.5‖片段〕变成可点页码 ── */
  answerOverride = `讲解：这段话在说注意力机制。〔p.5‖${snippet}〕\n\n另见〔p.3〕。`;
  await ask();
  const rendered = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#aiArea .page-ref')];
    return buttons.map((b) => ({ page: b.dataset.page, frag: b.dataset.fragment || '', label: b.textContent, title: b.title }));
  });
  check('带片段的引用渲染成页码按钮',
    rendered.some((b) => b.page === '5' && b.frag.length > 20 && b.frag.startsWith(snippet.slice(0, 20))),
    JSON.stringify(rendered).slice(0, 200));
  check('旧格式 〔p.3〕 仍是纯跳页按钮', rendered.some((b) => b.page === '3' && !b.frag), JSON.stringify(rendered).slice(0, 160));
  const visibleQuote = await page.evaluate(() => {
    const text = [...document.querySelectorAll('#aiArea .msg.assistant .text')].at(-1);
    return {
      all: text?.textContent || '',
      inline: [...(text?.querySelectorAll('.quote-inline') || [])].map((n) => n.textContent).join('\n'),
    };
  });
  check('被引原文渲染后仍然可见（不会被页码按钮吞掉）',
    visibleQuote.inline.includes(snippet.slice(0, 30)), visibleQuote.inline.slice(0, 80));
  check('回答正文同时保留被引原文', visibleQuote.all.includes(snippet.slice(0, 30)), visibleQuote.all.slice(0, 80));

  /* ── 1.5 P1.5：依据回执 + 编页码拦截 + 白名单外页码拦截 ── */
  const basisInfo = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    const basis = row?.querySelector('.entry-basis');
    const disclosure = row?.querySelector('.entry-basis-details');
    return { text: basis?.textContent || '', title: disclosure?.querySelector('summary')?.textContent || '',
      closed: disclosure ? !disclosure.open : false, inActions: !!disclosure?.closest('.acts') };
  });
  check('实际论文依据收到压缩显示', basisInfo.text.length > 0 && /(?:本次依据|Sources)/.test(basisInfo.text), basisInfo.text);
  check('依据默认收在消息操作区，展开后可读', basisInfo.closed && basisInfo.inActions
    && /(?:回答依据|Sources used)/.test(basisInfo.title), JSON.stringify(basisInfo));

  answerOverride = '编出来的页：〔p.99〕；白名单外的页：〔p.12‖这一页这次没提供〕。';
  await page.evaluate(() => window.__ctx.setScopeRange('current'));
  await wait(300);
  await ask();
  const droppedInfo = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    return {
      html: row?.querySelector('.text')?.textContent || '',
      refs: [...(row?.querySelectorAll('.page-ref') || [])].map((b) => b.dataset.page),
      plan: [...(row?.__chatJob?.citationPlan?.values?.() || [])],
    };
  });
  check('超出总页数的引用不渲染按钮（保持原文文字）',
    !droppedInfo.refs.includes('99') && droppedInfo.html.includes('p.99'), JSON.stringify({ refs: droppedInfo.refs, plan: droppedInfo.plan }));
  check('白名单外的页码不渲染按钮', !droppedInfo.refs.includes('12'), JSON.stringify(droppedInfo.refs));
  check('本条回答的引用计划记录了拦截原因', droppedInfo.plan.filter(item => item.level === 'drop').length >= 2, JSON.stringify(droppedInfo.plan));

  await page.evaluate(() => window.__ctx.setScopeRange('paper'));
  await wait(300);

  /* ── 2. 点击：跳页 + 高亮 + 激活态 ── */
  await clickQuoteRef();
  let s = await state();
  check('点击后跳到第 5 页', s.page === 5, String(s.page));
  check('页面上画出高亮块', s.hits > 0, `${s.hits} 块`);
  check('引用按钮进入激活态', s.active === 1 && s.quote?.page === 5, JSON.stringify(s.quote));
  const color = await page.evaluate(() => {
    const el = document.querySelector('.quote-hit');
    return el ? { bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow } : null;
  });
  check('高亮是柔和苔绿（不再是橙色描边框）',
    !!color && /rgba?\(\s*125\s*,\s*158\s*,\s*80/.test(color.bg) && !/255\s*,\s*1[0-9]{2}\s*,\s*[0-9]{1,2}/.test(color.bg),
    JSON.stringify(color));

  /* ── 3. 再点同一个 = toggle 取消 ── */
  await clickQuoteRef();
  s = await state();
  check('再点同一个引用取消高亮', s.hits === 0 && s.active === 0 && !s.quote?.page, JSON.stringify(s));

  /* ── 4. Esc 不再取消高亮（Esc 留给全屏）；再点同一个引用才取消 ── */
  await clickQuoteRef();
  await page.keyboard.press('Escape');
  await wait(200);
  s = await state();
  check('Esc 不再取消引用高亮', s.hits > 0 && s.active === 1, JSON.stringify(s));
  await clickQuoteRef();
  s = await state();
  check('再点同一个引用取消高亮', s.hits === 0 && s.active === 0 && !s.quote?.page, JSON.stringify(s));

  /* ── 5. 点正文任意处取消 ── */
  await clickQuoteRef();
  const vr = await page.evaluate(() => {
    const r = document.querySelector('#viewer').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(vr.x, vr.y);
  await wait(200);
  s = await state();
  check('点正文任意处取消高亮', s.hits === 0 && s.active === 0, JSON.stringify(s));

  /* ── 6. 翻页自动清除 ── */
  await clickQuoteRef();
  await page.evaluate(async () => { await window.__viewer.goToPage(6); });
  await wait(500);
  s = await state();
  check('翻到别的页自动清除高亮', s.hits === 0 && s.active === 0, JSON.stringify(s));

  /* ── 7. 切文档自动清除 ── */
  await page.evaluate(async () => { await window.__viewer.goToPage(5); });
  await clickQuoteRef();
  await openDoc('other-paper.pdf');
  s = await state();
  check('切换文档后高亮被清掉', s.hits === 0 && !s.quote?.page, JSON.stringify(s));

  /* ── 8. 负例：片段在页面里找不到 → 降级为纯页码按钮（P1.5：只跳页、不画假高亮） ── */
  await openDoc('citation-paper.pdf');
  await page.evaluate(() => {
    window.__ctx.setPanelVisible('chat', true);
    window.__ctx.setScopeRange('paper');
    window.__ctx.setAgentRead(false);
  });
  await wait(400);
  answerOverride = '找不到的引用：〔p.7‖这段原文根本不在这一页 XYZ_NOT_FOUND〕';
  await ask();
  const unverified = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    const btn = row?.querySelector('.page-ref[data-page="7"]');
    return {
      count: row?.querySelectorAll('.page-ref[data-page="7"]').length || 0,
      unverified: !!btn?.classList.contains('page-ref-unverified'),
      hasFragment: !!btn?.dataset.fragment,
      hasQuoteRef: !!row?.querySelector('.page-ref.quote-ref[data-page="7"]'),
      plan: [...(row?.__chatJob?.citationPlan?.values?.() || [])],
    };
  });
  check('片段核不上 → 降级为纯页码按钮（不是高亮引用）',
    unverified.count === 1 && unverified.unverified && !unverified.hasFragment && !unverified.hasQuoteRef,
    JSON.stringify(unverified));
  check('引用计划记录了片段核对失败并降级', unverified.plan.some(item => item.level === 'page-only' && item.reason === 'fragment-not-found'), JSON.stringify(unverified.plan));
  await page.evaluate(() => {
    const btn = document.querySelector('#aiArea .page-ref[data-page="7"]');
    btn?.click();
  });
  await wait(500);
  s = await state();
  check('片段找不到时仍跳到第 7 页', s.page === 7, String(s.page));
  check('片段找不到时不画假高亮/不留激活态', s.hits === 0 && s.active === 0 && !s.quote?.page, JSON.stringify(s));

  /* ── 9. 正文公式照常渲染成行内公式；引用片段只显示可见原文（不露 HTML 标签） ── */
  answerOverride = `公式正文：能量满足 $E=mc^2$ 的关系。引用这一句：〔p.5‖${snippet}〕`;
  await ask();
  const mathQuote = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    const inline = [...row.querySelectorAll('.quote-inline')].at(-1);
    const btn = [...row.querySelectorAll('.page-ref.quote-ref')].at(-1);
    return {
      hasKatex: !!row.querySelector('.text .katex'),
      text: inline?.textContent || '',
      frag: btn?.dataset.fragment || '',
      rawTag: /<(?:span|div)/.test(inline?.textContent || ''),
    };
  });
  check('正文公式渲染成行内公式', mathQuote.hasKatex, JSON.stringify(mathQuote));
  check('引用片段渲染成可见原文、不显示 HTML 标签',
    mathQuote.text.includes(snippet.slice(0, 20)) && !mathQuote.rawTag && mathQuote.frag.length > 20, JSON.stringify(mathQuote));
  check('引用片段的匹配文本是纯文本', mathQuote.frag.startsWith(snippet.slice(0, 20)), mathQuote.frag.slice(0, 60));

  await page.evaluate(async () => { await window.__viewer.goToPage(5); });
  await wait(500);
  const page5Text = await page.evaluate(async () => (await window.__viewer.getPageText(5)).replace(/\s+/g, ' ').trim());
  const longSnippet = page5Text.slice(0, 220);
  answerOverride = `长片段：〔p.5‖${longSnippet}〕`;
  await ask();
  const longInfo = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('#aiArea .page-ref.quote-ref')].at(-1);
    const inline = [...document.querySelectorAll('#aiArea .quote-inline')].at(-1);
    return { frag: btn?.dataset.fragment || '', text: inline?.textContent || '' };
  });
  check('超过 200 字的整句片段也能渲染', longInfo.frag.length > 200 && longInfo.text.length > 200,
    `frag=${longInfo.frag.length} text=${longInfo.text.length}`);
  await clickQuoteRef(5);
  s = await state();
  const cover = await page.evaluate(() => {
    const widths = [...document.querySelectorAll('.quote-hit')].map((el) => parseFloat(el.style.width || '0'));
    return { hits: widths.length, widest: Math.max(0, ...widths), total: widths.reduce((a, b) => a + b, 0) };
  });
  check('高亮覆盖整句（多块、总宽明显大于单块）', s.hits >= 2 && cover.hits >= 2 && cover.total > cover.widest * 1.6,
    JSON.stringify(cover));

  /* ── 10. 点答案的页码标签 / 原文引用块 → 跳到文中并高亮 ── */
  const pgClicked = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    const pg = row?.querySelector('.role .pg');
    pg?.click();
    return !!pg;
  });
  await wait(700);
  s = await state();
  check('点问答的页码标签也跳到文中并高亮', pgClicked && s.hits > 0, JSON.stringify(s));

  const refSnippet = page5Text.slice(60, 150);
  await page.evaluate(async (t) => { window.__ctx.doExplain({ text: t, cleanText: t, page: 5 }); }, refSnippet);
  await page.waitForFunction(() => !window.__state.busy, { timeout: 30000 });
  await wait(300);
  const refClicked = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')]
      .find((n) => n.querySelector('.tag')?.textContent === 'explanation');
    const ref = row?.querySelector('.ref.ref-jump');
    ref?.click();
    return !!ref;
  });
  await wait(700);
  s = await state();
  check('点答案里的原文引用块也高亮文中原文', refClicked && s.hits > 0, JSON.stringify(s));

  /* ── 11. 连续点同一个引用：不重建页面、不来回滚动（不闪） ── */
  // 先点一次建立当前引用状态，再连点同一个：位置不应再动
  await page.evaluate(() => { [...document.querySelectorAll('.page-ref.quote-ref')].at(-1)?.click(); });
  await wait(600);
  const beforeRepeat = await page.evaluate(() => {
    const canvas = document.querySelector('.page[data-page="5"] canvas');
    if (canvas) canvas.dataset.testMark = 'keep';
    return { marked: !!canvas, top: document.querySelector('#viewer').scrollTop };
  });
  for (let i = 0; i < 2; i += 1) {
    await page.evaluate(() => { [...document.querySelectorAll('.page-ref.quote-ref')].at(-1)?.click(); });
    await wait(450);
  }
  await page.evaluate(() => { [...document.querySelectorAll('.page-ref.quote-ref')].at(-1)?.click(); });
  await wait(450);
  const afterRepeat = await page.evaluate(() => ({
    marked: document.querySelector('.page[data-page="5"] canvas')?.dataset.testMark === 'keep',
    top: document.querySelector('#viewer').scrollTop,
    hits: document.querySelectorAll('.quote-hit').length,
    page: window.__viewer.current,
  }));
  check('连点同一个引用不重建页面画布（不闪）', beforeRepeat.marked && afterRepeat.marked, JSON.stringify(afterRepeat));
  check('连点同一个引用不来回滚动', Math.abs(afterRepeat.top - beforeRepeat.top) <= 2,
    `${beforeRepeat.top} → ${afterRepeat.top}`);
  check('连点同一个引用最终仍在第 5 页', afterRepeat.page === 5, JSON.stringify(afterRepeat));

  /* ── 12. 跨页引用：换页处被切开的片段，两页都要高亮（不能只画第一页） ── */
  await page.evaluate(async () => { await window.__viewer.goToPage(5); });
  await wait(500);
  const crossFrag = await page.evaluate(async () => {
    const p5 = String(await window.__viewer.getPageText(5)).replace(/\s+/g, ' ').trim();
    const p6 = String(await window.__viewer.getPageText(6)).replace(/\s+/g, ' ').trim();
    return `${p5.slice(-70).trim()} ${p6.slice(0, 70).trim()}`;
  });
  answerOverride = `跨页：〔p.5‖${crossFrag}〕`;
  await ask();
  // 点最新那条跨页引用（同一页可能有多条旧引用，按 DOM 顺序取最后一条）
  await page.evaluate(() => {
    [...document.querySelectorAll('.page-ref.quote-ref')].filter((b) => b.dataset.page === '5').at(-1)?.click();
  });
  await wait(900);
  const cross = await page.evaluate(() => ({
    p5: document.querySelectorAll('.page[data-page="5"] .quote-hit').length,
    p6: document.querySelectorAll('.page[data-page="6"] .quote-hit').length,
    extra: Object.keys(window.__viewer._quote?.extra || {}),
  }));
  check('跨页引用：第一页部分有高亮', cross.p5 > 0, JSON.stringify(cross));
  check('跨页引用：下一页接着高亮（不再只画第一页）', cross.p6 > 0 && cross.extra.includes('6'), JSON.stringify(cross));

  /* ── 13. 组合页码〔p.3, p.5–6, p.7〕：一个括号里多个页码逐项渲染成按钮（新会话避免追问材料受限） ── */
  await page.evaluate(() => { window.__ctx.newSession(); });
  await wait(600);
  await page.evaluate(() => {
    window.__ctx.setPanelVisible('chat', true);
    window.__ctx.setScopeRange('paper');
  });
  await wait(500);
  answerOverride = '组合依据：〔p.3, p.5–6, p.7〕。';
  await ask();
  const comboRefs = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    return {
      refs: [...(row?.querySelectorAll('.page-ref') || [])].map((b) => ({ page: b.dataset.page, label: b.textContent })),
      text: row?.querySelector('.text')?.textContent || '',
    };
  });
  check('组合页码逐项渲染成页码按钮',
    comboRefs.refs.length === 3 && comboRefs.refs.some((b) => b.page === '3')
      && comboRefs.refs.some((b) => b.page === '5' && b.label === 'p.5–6')
      && comboRefs.refs.some((b) => b.page === '7'),
    JSON.stringify(comboRefs.refs));
  check('组合页码不残留原始〔p. 文本', !/〔\s*p\./.test(comboRefs.text), comboRefs.text.slice(0, 120));

  /* Citation display defaults to inline: page labels stay inside their sentence. */
  const inlineInfo = await page.evaluate(() => {
    const box = document.createElement('div');
    box.innerHTML = window.__ctx.renderAnswerHTML('First claim.〔p.5〕 Second claim.〔p.3〕\n\nThird claim.〔p.5〕');
    return { mode: window.__ctx.citationDisplay, rows: box.querySelectorAll('.citation-sources').length,
      prose: [...box.querySelectorAll('p .page-ref')].map(button => button.dataset.page) };
  });
  check('引用显示默认句中页码，不生成来源行', inlineInfo.mode === 'inline' && inlineInfo.rows === 0
    && JSON.stringify(inlineInfo.prose) === JSON.stringify(['5', '3', '5']), JSON.stringify(inlineInfo));
  const paragraphInfo = await page.evaluate(() => {
    window.__ctx.setCitationDisplay('paragraph');
    const box = document.createElement('div');
    box.innerHTML = window.__ctx.renderAnswerHTML('First claim.〔p.5〕 Second claim.〔p.3〕\n\nThird claim.〔p.5〕');
    return [...box.children].map(node => node.classList.contains('citation-sources')
      ? [...node.querySelectorAll('.page-ref')].map(button => button.dataset.page).join(',') : node.nodeName);
  });
  check('段落模式在每个含引用的段落之后放来源行', JSON.stringify(paragraphInfo) === JSON.stringify(['P', '5,3', 'P', '5']), JSON.stringify(paragraphInfo));
  const pseudoInfo = await page.evaluate(() => {
    window.__ctx.setCitationDisplay('section');
    const box = document.createElement('div');
    box.innerHTML = window.__ctx.renderAnswerHTML('**Problem**\n\nA claim.〔p.5〕\n\n**Method:**\n\nAnother claim.〔p.3〕\n\n---\n\nA closing claim.〔p.7〕');
    return [...box.querySelectorAll('.citation-sources')].map(node => [...node.querySelectorAll('.page-ref')].map(button => button.dataset.page).join(','));
  });
  check('小节模式也按加粗伪标题与分隔线分组，而不是全部堆到末尾', JSON.stringify(pseudoInfo) === JSON.stringify(['5', '3', '7']), JSON.stringify(pseudoInfo));

  /* Section display: repeated inline page labels become one source per section, including saved answers. */
  answerOverride = `## Problem\n\nA first finding.〔p.5〕 Another observation.〔p.5〕\n\n`
    + `> ${snippet}〔p.5‖${snippet}〕\n\nThe same page supports the conclusion.〔p.5〕\n\n`
    + `## Method\n\nA separate section still has its own source.〔p.5〕 Additional evidence.〔p.3〕`;
  await ask();
  const compactInfo = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].at(-1);
    window.__compactCitationEntryId = row.__sessionRecord.id;
    const body = row.querySelector('.text');
    return {
      rows: [...body.querySelectorAll('.citation-sources')].map(node => [...node.querySelectorAll('.page-ref')].map(button => button.dataset.page)),
      proseRefs: [...body.querySelectorAll('.page-ref')].filter(node => !node.closest('.citation-sources')).length,
      quote: body.querySelector('blockquote')?.textContent.trim() || '',
      quoteButton: body.querySelector('blockquote .citation-quote-link')?.tagName,
      quotePayload: body.querySelector('blockquote .citation-quote-link')?.dataset.fragment,
      sourcePayload: body.querySelector('.citation-sources .page-ref')?.dataset.fragment,
      sourceFragments: body.querySelector('.citation-sources .page-ref')?.dataset.fragments,
      border: getComputedStyle(body.querySelector('.citation-sources .page-ref')).borderTopWidth,
      raw: row.__sessionRecord.text,
    };
  });
  check('同一小节多次页码合并，小节之间仍保留各自来源', JSON.stringify(compactInfo.rows) === JSON.stringify([['5'], ['5', '3']]), JSON.stringify(compactInfo.rows));
  check('正文与原文引用块中不再穿插页码按钮', compactInfo.proseRefs === 0);
  check('blockquote原句只显示一次且保留原生键盘按钮', compactInfo.quote === snippet && compactInfo.quoteButton === 'BUTTON', compactInfo.quote);
  check('原句与合并来源都保留正确高亮片段', compactInfo.quotePayload === snippet && compactInfo.sourcePayload === snippet
    && JSON.parse(compactInfo.sourceFragments || '[]').includes(snippet));
  check('来源是紧凑无边框链接，不再使用正文大按钮', compactInfo.border === '0px', compactInfo.border);
  await page.evaluate(() => window.__ctx.clearQuoteHighlight());
  await page.$eval('#aiArea .msg.assistant:last-child blockquote .citation-quote-link', button => button.focus());
  await page.keyboard.press('Enter'); await wait(500);
  s = await state();
  check('键盘激活可见原句仍定位和高亮原文', s.page === 5 && s.hits > 0, JSON.stringify({ page: s.page, hits: s.hits }));
  await page.evaluate(() => window.__ctx.clearQuoteHighlight());
  await page.$eval('#aiArea .msg.assistant:last-child .citation-sources .page-ref', button => button.click());
  await wait(500); s = await state();
  check('合并后的来源按钮仍定位和高亮原文', s.page === 5 && s.hits > 0, JSON.stringify({ page: s.page, hits: s.hits }));
  const rawCases = await page.evaluate(({ snippet }) => {
    const render = raw => { const box = document.createElement('div'); box.innerHTML = window.__ctx.renderAnswerHTML(raw); return box; };
    const samePage = render(`〔p.5〕 〔《other-paper.pdf》p.5〕 〔p.5〕 〔《other-paper.pdf》p.5〕`);
    const standalone = render(`> ${snippet}〔p.5‖${snippet}〕\n\nA different original sentence: 〔p.5‖another distinct quotation〕`);
    const resnet = 'with the network depth increasing, accuracy gets saturated (which might be unsurprising) and then degrades rapidly';
    const reported = render(`## Problem\n\nFinding.〔p.1〕 Another finding.〔p.1〕\n\n> ${resnet}〔p.1‖${resnet}〕`);
    return {
      fullTitle: render('〔《Harry Potter The Complete Collection.pdf》p.297〕').querySelector('.other-paper-ref')?.textContent,
      targets: [...samePage.querySelectorAll('.citation-sources .page-ref')].map(button => [button.dataset.paper || '', button.dataset.page]),
      standalone: standalone.querySelector('.quote-inline')?.textContent,
      resnetText: reported.querySelector('blockquote')?.textContent.trim(),
      resnetSources: reported.querySelectorAll('.citation-sources .page-ref').length,
    };
  }, { snippet });
  check('来源保留完整长书名和页码', rawCases.fullTitle === '《Harry Potter The Complete Collection》p.297', rawCases.fullTitle);
  check('同页的跨论文来源不被错误合并', JSON.stringify(rawCases.targets) === JSON.stringify([['', '5'], ['other-paper.pdf', '5']]), JSON.stringify(rawCases.targets));
  check('独立的不同原句仍然可见', rawCases.standalone === 'another distinct quotation');
  check('用户ResNet示例保留一份原句和一个小节来源', rawCases.resnetText === 'with the network depth increasing, accuracy gets saturated (which might be unsurprising) and then degrades rapidly'
    && rawCases.resnetSources === 1);
  const savedSid = await page.evaluate(async () => { await window.__ctx.saveSessionNow(); return window.__ctx.activeSession; });
  await page.screenshot({ path: path.join(scratch, 'compact-sources.png') });
  await openDoc('citation-paper.pdf');
  await page.evaluate(async sid => {
    const sessions = await import('/js/sessions.js'); sessions.sessionsHideEntryCard();
    await window.__ctx.switchSession(sid, { force: true });
    window.__ctx.setPanelVisible('chat', true);
  }, savedSid);
  const restored = await page.evaluate(raw => {
    const row = [...document.querySelectorAll('#aiArea .msg.assistant')].find(node => node.__sessionRecord?.text === raw);
    return { rows: row?.querySelectorAll('.citation-sources').length || 0,
      buttons: row?.querySelectorAll('.citation-sources .page-ref').length || 0,
      quote: row?.querySelector('blockquote')?.textContent.trim(), raw: row?.__sessionRecord?.text };
  }, compactInfo.raw);
  check('保存的旧回答恢复后也采用来源行且不修改原始回答', restored.rows === 2 && restored.buttons === 3
    && restored.quote === snippet && restored.raw === compactInfo.raw, JSON.stringify(restored));

  check('操作期间没有页面错误', pageErrors.length === 0, pageErrors.join(' | '));
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n引用定位：${checks.length - failed.length}/${checks.length} 通过`);
  fs.writeFileSync(path.join(scratch, 'evidence.json'), JSON.stringify({ mode: desktop ? 'desktop' : 'node', checks, pageErrors }, null, 2), 'utf8');
  console.log(`Evidence: ${scratch}`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { await stopChild(reader); } catch { /* ignore */ }
  try { upstream.closeAllConnections?.(); await new Promise((r) => upstream.close(r)); } catch { /* ignore */ }
}
