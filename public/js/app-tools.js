/**
 * App-tool executor: the broker relays prt tools that only exist in the browser
 * (web search, paper discovery, library full-text search, PDF reading, learning
 * memory, folders) to a live reader window, which runs them with the existing
 * frontend code and posts the result back.
 *
 * Every call carries its own `access` grant ({paperIds, capabilities, internal,
 * conversationId}). The executor is the last enforcement point: a paper outside
 * `access.paperIds` is never read and never reported, and a write without
 * `library:write` is refused even if the broker already checked.
 *
 * Results are plain JSON; failures return {ok:false, error:{code, message}} so
 * the agent sees a real tool error instead of a silent empty result.
 */

const PAGE_LIMIT = 12;
const PAGE_CHARS = 60000;

/** Tools that mutate the library, with the capability each one needs. */
const WRITE_CAPABILITY = { prt_create_folder: 'library:write', prt_move_paper: 'library:write' };

export const APP_TOOL_NAMES = ['prt_search_web', 'prt_discover_papers', 'prt_search_library_text', 'prt_search_in_paper',
  'prt_read_pages', 'prt_get_outline', 'prt_get_selection', 'prt_read_memory', 'prt_list_folders',
  'prt_create_folder', 'prt_move_paper'];

class ToolError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}
const fail = (code, message) => { throw new ToolError(code, message); };

const str = (value, max = 400) => typeof value === 'string' ? value.slice(0, max) : '';
const int = value => Number.isSafeInteger(value) ? value : null;
const strings = value => (Array.isArray(value) ? value : []).filter(row => typeof row === 'string' && row.trim())
  .slice(0, 8).map(row => row.slice(0, 400));
const pageNumber = value => Number.isSafeInteger(value) && value > 0 && value <= 1000000 ? value : null;

/** The identity prt tools speak is paperId; the browser code still keys on docId/path. */
const paperIdOf = paper => String(paper?.paperId || paper?.docId || '');
const pathOf = paper => String(paper?.path || paper?.name || '');

export function createAppToolExecutor({
  getPapers = () => [], getFolders = () => [], refreshPapers = async () => {},
  webSearch = null, discoverPapers = null, publishDiscovery = () => {}, searchLibraryPages = null,
  searchInPaper = null, readPages = null, readOutline = null, getSelection = () => null,
  readMemory = null, createFolder = null, movePaper = null, webAllowed = () => true,
  now = () => Date.now(),
} = {}) {
  /** Papers this call may see at all. Everything else is invisible, not just unreadable. */
  function visiblePapers(access) {
    const papers = Array.isArray(getPapers()) ? getPapers() : [];
    if (access?.paperIds === '*') return papers.slice();
    const allowed = new Set((Array.isArray(access?.paperIds) ? access.paperIds : []).map(String));
    return papers.filter(paper => allowed.has(paperIdOf(paper)));
  }
  function requirePaper(access, paperId) {
    const wanted = String(paperId || '');
    if (!wanted) fail('invalid_argument', 'paperId is required');
    const papers = visiblePapers(access);
    const paper = papers.find(row => paperIdOf(row) === wanted) || papers.find(row => pathOf(row) === wanted);
    if (!paper) {
      const known = (Array.isArray(getPapers()) ? getPapers() : []).some(row => paperIdOf(row) === wanted);
      if (known) fail('permission_denied', 'This conversation is not authorized to read that paper.');
      fail('paper_not_found', 'No paper with that paperId is in the library.');
    }
    return paper;
  }
  function requireCapability(access, capability) {
    const list = Array.isArray(access?.capabilities) ? access.capabilities : [];
    if (!list.includes(capability)) fail('permission_denied', `This connection lacks the ${capability} capability.`);
  }
  function requireWeb(access, label) {
    if (webAllowed(access) !== false) return;
    fail('web_search_off', `${label} is unavailable: this conversation turned web search off in prt.`);
  }

  const handlers = {
    async prt_search_web(args, access, signal) {
      requireWeb(access, 'Web search');
      const query = str(args.query, 200).trim();
      if (!query) fail('invalid_argument', 'query is required');
      if (!webSearch) fail('tool_unavailable', 'Web search is not available in this window.');
      const limit = Math.max(1, Math.min(8, int(args.limit) || 6));
      const results = await webSearch(query, signal);
      return { query, results: (Array.isArray(results) ? results : []).slice(0, limit)
        .map(row => ({ title: str(row.title, 300), url: str(row.url, 2048), snippet: str(row.snippet, 900) })) };
    },

    async prt_discover_papers(args, access, signal) {
      const query = str(args.query, 400).trim();
      if (!query) fail('invalid_argument', 'query is required');
      if (!discoverPapers) fail('tool_unavailable', 'Paper discovery is not available in this window.');
      const useWeb = args.useWeb !== false;
      // Online discovery is a web request; an in-app conversation with web turned off gets a real error.
      if (useWeb) requireWeb(access, 'Online paper discovery');
      const mode = ['auto', 'known', 'topic'].includes(args.mode) ? args.mode : 'auto';
      const allowed = new Set(visiblePapers(access).map(paperIdOf));
      const byPath = new Map(), byDocId = new Map();
      for (const paper of visiblePapers(access)) { byPath.set(pathOf(paper), paper); byDocId.set(String(paper.docId || ''), paper); }
      // Local hits outside the grant are dropped before anything leaves the executor.
      const scopeRows = rows => (Array.isArray(rows) ? rows : []).map(match => {
        const paper = byPath.get(String(match.path || '')) || byDocId.get(String(match.docId || ''));
        return paper ? { ...match, paperId: paperIdOf(paper) } : null;
      }).filter(row => row && allowed.has(row.paperId));
      const annotate = result => ({ ...result, local: { ...(result?.local || {}), matches: scopeRows(result?.local?.matches),
        relatedMatches: scopeRows(result?.local?.relatedMatches), referenceMatches: scopeRows(result?.local?.referenceMatches) } });
      const published = result => {
        // Cards belong to the answer of the conversation whose turn asked for them.
        try { publishDiscovery(annotate(result), { conversationId: access?.conversationId || null, internal: access?.internal === true }); }
        catch { /* A missing answer entry must not fail the tool. */ }
      };
      const result = await discoverPapers(query, strings(args.keywords), { useWeb, mode,
        titles: strings(args.titles), aliases: strings(args.aliases), signal,
        onResult: row => published(row) });
      published(result);
      const scoped = annotate(result);
      return { query, mode, local: { status: scoped.local.status || '', coverage: scoped.local.coverage || null,
        matches: scoped.local.matches.map(row => ({ paperId: row.paperId, title: row.title, path: row.path,
          folder: row.folder, page: row.page, snippet: row.snippet, relation: row.relation })) },
      online: { status: scoped.online?.status || 'idle',
        results: (scoped.online?.results || []).map(row => ({ title: row.title, url: row.url, pdfUrl: row.pdfUrl,
          year: row.year, source: row.source, snippet: row.snippet })) } };
    },

    async prt_search_library_text(args, access, signal) {
      const query = str(args.query, 400).trim();
      if (!query) fail('invalid_argument', 'query is required');
      if (!searchLibraryPages) fail('tool_unavailable', 'Library search is not available in this window.');
      const scope = args.scope === 'folder' ? 'folder' : 'all';
      const folder = str(args.folder, 500);
      if (scope === 'folder' && !folder) fail('invalid_argument', 'folder is required when scope is "folder"');
      const papers = visiblePapers(access);
      const result = await searchLibraryPages(query, scope, { papers, folder, signal, maxHits: 60 });
      const byDocId = new Map(papers.map(paper => [String(paper.docId || ''), paper]));
      const hits = (result?.hits || []).map(hit => {
        const paper = byDocId.get(String(hit.docId || ''));
        if (!paper) return null;
        return { paperId: paperIdOf(paper), name: paper.name || pathOf(paper), folder: paper.folder || '',
          page: hit.page, snippet: str(hit.snippet, 600) };
      }).filter(Boolean);
      return { query, scope, hits, papersScanned: int(result?.scanned) ?? 0,
        papersTotal: int(result?.total) ?? papers.length, truncated: !!result?.truncated };
    },

    async prt_search_in_paper(args, access, signal) {
      const paper = requirePaper(access, args.paperId);
      const query = str(args.query, 400).trim();
      if (!query) fail('invalid_argument', 'query is required');
      if (!searchInPaper) fail('tool_unavailable', 'Paper search is not available in this window.');
      const result = await searchInPaper(paper, query, { signal, maxHits: 20 });
      return { paperId: paperIdOf(paper), hits: (result?.hits || []).map(hit => ({ page: hit.page, snippet: str(hit.snippet, 600) })),
        pagesScanned: int(result?.scanned) ?? 0, pageCount: int(result?.numPages) ?? 0, truncated: !!result?.truncated };
    },

    async prt_read_pages(args, access, signal) {
      const paper = requirePaper(access, args.paperId);
      if (!readPages) fail('tool_unavailable', 'Page reading is not available in this window.');
      const from = pageNumber(args.fromPage);
      if (!from) fail('invalid_argument', 'fromPage must be a positive integer');
      const to = pageNumber(args.toPage) || from;
      if (to < from) fail('invalid_argument', 'toPage must not be smaller than fromPage');
      const maxChars = Math.max(1000, Math.min(PAGE_CHARS, int(args.maxChars) || PAGE_CHARS));
      const wanted = [];
      for (let page = from; page <= to && wanted.length < PAGE_LIMIT; page++) wanted.push(page);
      const result = await readPages(paper, wanted, { signal });
      const pageCount = int(result?.numPages) ?? 0;
      if (pageCount && from > pageCount) {
        fail('page_out_of_range', `This paper has ${pageCount} PDF pages; page ${from} does not exist.`);
      }
      const pages = [];
      let used = 0, truncated = to - from + 1 > wanted.length;
      for (const row of result?.pages || []) {
        if (used >= maxChars) { truncated = true; break; }
        const text = String(row.text || '');
        const clipped = text.length > maxChars - used ? text.slice(0, maxChars - used) : text;
        if (clipped.length < text.length) truncated = true;
        used += clipped.length;
        pages.push({ pdfPage: row.page, text: clipped, textStatus: text.trim() ? 'available' : 'no_text' });
      }
      return { paperId: paperIdOf(paper), documentRevision: paper.documentRevision || null, pageCount, pages, truncated };
    },

    async prt_get_outline(args, access, signal) {
      const paper = requirePaper(access, args.paperId);
      if (!readOutline) fail('tool_unavailable', 'Outlines are not available in this window.');
      const result = await readOutline(paper, { signal });
      return { paperId: paperIdOf(paper), pageCount: int(result?.pageCount) ?? 0,
        outline: (result?.outline || []).slice(0, 400).map(row => ({ title: str(row.title, 300),
          pdfPage: pageNumber(row.pdfPage) || null, level: Math.max(1, Math.min(6, int(row.level) || 1)) })) };
    },

    async prt_get_selection(_args, access) {
      const selection = getSelection();
      if (!selection?.text) return { text: null };
      const papers = visiblePapers(access);
      const paper = papers.find(row => paperIdOf(row) === String(selection.paperId || ''));
      // Selected text in an unauthorized paper is not readable content for this grant.
      if (!paper) return { text: null };
      return { paperId: paperIdOf(paper), title: str(selection.title, 300) || paper.name || pathOf(paper),
        pdfPage: pageNumber(selection.pdfPage) || null, text: str(selection.text, 4000) };
    },

    async prt_read_memory(args) {
      const topic = str(args.topic, 400).trim();
      if (!topic) fail('invalid_argument', 'topic is required');
      if (!readMemory) fail('tool_unavailable', 'Learning memory is not available in this window.');
      const result = await readMemory(topic);
      return { topic, items: (result?.items || []).slice(0, 12) };
    },

    async prt_list_folders(_args, access) {
      const papers = visiblePapers(access);
      const counts = new Map();
      for (const paper of papers) {
        const folder = String(paper.folder || '');
        counts.set(folder, (counts.get(folder) || 0) + 1);
      }
      const folders = (Array.isArray(getFolders()) ? getFolders() : [])
        .map(row => ({ path: String(row?.path || ''), paperCount: counts.get(String(row?.path || '')) || 0 }))
        .filter(row => row.path);
      const root = counts.get('') || 0;
      return { folders: [{ path: '', paperCount: root }, ...folders].slice(0, 400) };
    },

    async prt_create_folder(args, access) {
      requireCapability(access, 'library:write');
      const path = str(args.path, 500).trim().replace(/^\/+|\/+$/g, '');
      if (!path) fail('invalid_argument', 'path is required');
      if (!createFolder) fail('tool_unavailable', 'Folder creation is not available in this window.');
      const parts = path.split('/').filter(Boolean);
      if (parts.length > 8) fail('invalid_argument', 'Folder paths are limited to 8 levels.');
      const existing = (Array.isArray(getFolders()) ? getFolders() : []).some(row => String(row?.path || '') === path);
      if (existing) return { status: 'applied', path };
      let created = '';
      let parent = '';
      for (const part of parts) {
        const target = parent ? `${parent}/${part}` : part;
        const known = (Array.isArray(getFolders()) ? getFolders() : []).some(row => String(row?.path || '') === target);
        created = known ? target : String(await createFolder(part, parent) || target);
        parent = created;
      }
      await refreshPapers();
      return { status: 'applied', path: created || path };
    },

    async prt_move_paper(args, access) {
      requireCapability(access, 'library:write');
      const paper = requirePaper(access, args.paperId);
      if (!movePaper) fail('tool_unavailable', 'Moving papers is not available in this window.');
      const folder = str(args.folder, 500).trim().replace(/^\/+|\/+$/g, '');
      const from = String(paper.folder || '');
      const source = pathOf(paper);
      if (folder === from) return { status: 'applied', paperId: paperIdOf(paper), from, to: folder };
      if (folder && !(Array.isArray(getFolders()) ? getFolders() : []).some(row => String(row?.path || '') === folder)) {
        fail('folder_not_found', 'No such library folder; create it first with prt_create_folder.');
      }
      await movePaper(source, folder);
      await refreshPapers();
      return { status: 'applied', paperId: paperIdOf(paper), from, to: folder };
    },
  };

  /**
   * Run one relayed call. Resolves with the result envelope the window posts
   * back; it never throws, so the polling loop always acknowledges the call.
   */
  async function execute(appCall) {
    const tool = String(appCall?.tool || '');
    const args = appCall?.args && typeof appCall.args === 'object' ? appCall.args : {};
    const access = appCall?.access && typeof appCall.access === 'object' ? appCall.access : { paperIds: [], capabilities: [] };
    const handler = handlers[tool];
    if (!handler) return { ok: false, error: { code: 'tool_unknown', message: `prt cannot run ${tool || 'this tool'} in a reader window.` } };
    const deadlineAt = Number(appCall?.deadlineAt) || 0;
    if (deadlineAt && deadlineAt <= now()) return { ok: false, error: { code: 'app_call_expired', message: 'The tool call expired before this window could run it.' } };
    const controller = new AbortController();
    const timer = deadlineAt ? setTimeout(() => controller.abort(new ToolError('app_call_expired', 'The tool call ran past its deadline.')),
      Math.max(1, deadlineAt - now())) : 0;
    try {
      const capabilities = Array.isArray(access.capabilities) ? access.capabilities : [];
      if (!capabilities.includes('read')) return { ok: false, error: { code: 'permission_denied', message: 'This connection has no read capability.' } };
      const needed = WRITE_CAPABILITY[tool];
      if (needed) requireCapability(access, needed);
      const value = await handler(args, access, controller.signal);
      return { ok: true, value };
    } catch (error) {
      const expired = controller.signal.aborted && !(error instanceof ToolError);
      const code = error instanceof ToolError ? error.code : expired ? 'app_call_expired' : 'app_tool_failed';
      return { ok: false, error: { code, message: String(error?.message || code).slice(0, 600) } };
    } finally { if (timer) clearTimeout(timer); }
  }

  return { execute, tools: APP_TOOL_NAMES.slice() };
}
