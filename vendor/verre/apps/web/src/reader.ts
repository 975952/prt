import { client } from "./api/client";
import type { ContentBlock } from "./api/types";
import { getPrefs, resolvedLanguage, resolveSavedAgentOptions } from "./state/prefs";
import { translate } from "./i18n";
import { actions, useStore } from "./state/store";

const parentOrigin = new URLSearchParams(location.hash.slice(1)).get("prtOrigin");
export const readerOrigin = parent !== window && parentOrigin !== location.origin
  && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d*$/.test(parentOrigin ?? "") ? parentOrigin : null;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const post = (message: object) => { if (readerOrigin) parent.postMessage(message, readerOrigin); };
type Context = { text?: string; images?: string[]; error?: string };
const requests = new Map<string, (context?: Context) => void>();
const receipts = new Map<string, object>();
const tasks = new Map<string, AbortController>();
type Input = { text: string; image: string; send: boolean; context?: Context };
let composer: ((input: Input) => Promise<boolean>) | null = null;
const imagePattern = /^data:(image\/(?:png|jpeg|webp));base64,/;
export function readerImage(url: string) {
  const prefix = imagePattern.exec(url);
  return prefix ? { mimeType: prefix[1]!, data: url.slice(prefix[0].length), url } : null;
}

export function attachReaderComposer(callback: NonNullable<typeof composer>) {
  composer = callback;
  post({ type: "verre/prt-draft-ready", ready: true });
  return () => {
    if (composer === callback) { composer = null; post({ type: "verre/prt-draft-ready", ready: false }); }
  };
}

export function appendContext(content: ContentBlock[], context: Context | undefined, imageInput: boolean, agentName: string) {
  if (context?.error) throw new Error(context.error);
  if (!context?.text) return content;
  const result: ContentBlock[] = [...content, { type: "text", text: context.text }];
  const lang = resolvedLanguage(getPrefs().language ?? "system");
  if (context.images?.length && !imageInput) throw new Error(translate(lang, "composer.noImages", { agent: agentName }));
  for (const raw of context.images ?? []) {
    const image = readerImage(raw);
    if (!image) throw new Error(translate(lang, "composer.attachFailed"));
    result.push({ type: "image", data: image.data, mimeType: image.mimeType, uri: null });
  }
  return result;
}

export function withReaderContext(content: ContentBlock[], imageInput: boolean, agentName: string): Promise<ContentBlock[]> {
  if (!readerOrigin) return Promise.resolve(content);
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const finish = (context?: Context) => {
      clearTimeout(timer); requests.delete(id);
      try { resolve(appendContext(content, context, imageInput, agentName)); } catch (error) { reject(error); }
    };
    const timer = setTimeout(() => finish({ error: translate(resolvedLanguage(getPrefs().language ?? "system"), "reader.pageTimeout") }), 30000);
    requests.set(id, finish);
    const text = content.find(block => block.type === "text")?.text || "";
    const sourceId = text.match(/\[PDF\]\(#prt-source-([\da-f-]{36})\)/i)?.[1];
    post({ type: "verre/prt-context", id, question: text, sourceId, hasUserImage: content.some(block => block.type === "image") });
  });
}

// Classification uses its own native thread so it cannot change the visible conversation or draft.
async function classify(messages: { content: string | { type: string; text?: string; image_url?: { url: string } }[] }[], signal: AbortSignal) {
  const { agents } = await client().request("agents.list", {});
  const usable = agents.filter(a => a.installed && !a.error && useStore.getState().settings?.agents[a.id]?.enabled !== false);
  const agent = usable.find(a => a.id === getPrefs().lastAgent) ?? usable.find(a => a.auth.state !== "required") ?? usable[0];
  if (!agent) throw new Error("Verre: no available agent");
  const content: ContentBlock[] = [];
  for (const msg of messages) {
    if (typeof msg.content === "string") content.push({ type: "text", text: msg.content });
    else for (const part of msg.content) {
      if (part.type === "text" && part.text) content.push({ type: "text", text: part.text });
      if (part.type === "image_url" && part.image_url) {
        const image = readerImage(part.image_url.url);
        if (image) content.push({ type: "image", data: image.data, mimeType: image.mimeType, uri: null });
      }
    }
  }
  signal.throwIfAborted();
  const available = await client().request("agents.options", { agentId: agent.id });
  const options = resolveSavedAgentOptions(agent.id, null, available.options.filter(o => ["model", "thought_level"].includes(o.category)), "project");
  signal.throwIfAborted();
  const { thread } = await client().request("threads.start", { agentId: agent.id, cwd: "", content, options, clientMessageId: crypto.randomUUID() });
  const threadId = thread.id;
  try {
    for (;;) {
      signal.throwIfAborted();
      const state = await client().request("threads.open", { threadId });
      const end = state.items.findLast(item => item.type === "turn_end");
      if (end || !["running", "awaiting_input"].includes(state.thread.status)) {
        const answer = state.items.flatMap(item => item.type === "agent_message" ? [item.text] : []).join("\n");
        if (answer.trim()) return answer;
        throw new Error("Verre: " + (end?.type === "turn_end" ? end.stopReason : state.thread.status));
      }
      if (state.thread.status === "awaiting_input") throw new Error("Verre: agent requires input");
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  } finally {
    await client().request("threads.detach", { threadId, force: true }).catch(() => {});
    await client().request("threads.update", { threadId, archived: true }).catch(() => {});
  }
}

export function readerConnected() {
  post({ type: "verre/prt-loaded" });
}

if (readerOrigin) {
  document.addEventListener("click", event => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    const href = link?.getAttribute("href");
    if (event.isTrusted && href?.startsWith("#prt-source-") && uuid.test(href.slice(12))) {
      event.preventDefault(); post({ type: "verre/prt-citation", id: href.slice(12) });
    }
  }, true);
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]'))
      post({ type: "verre/prt-back" });
  });
  window.addEventListener("message", async event => {
    if (event.origin !== readerOrigin || event.source !== parent) return;
    const msg = event.data;
    if (msg?.type === "prt/navigate") {
      if (msg.view === "settings") actions.navigate({ view: "settings", section: "agents" });
      if (msg.view === "new") actions.navigate({ view: "new", projectPath: null, agentId: null });
      if (msg.view === "history") useStore.setState({ paletteOpen: true });
      return;
    }
    if (msg?.type === "prt/compose") {
      if (!composer) actions.navigate({ view: "new", projectPath: null, agentId: null });
      return;
    }
    if (!uuid.test(msg?.id)) return;
    if (msg.type === "prt/context") { requests.get(msg.id)?.(msg.context || undefined); return; }
    if (msg.type === "prt/cancel") { tasks.get(msg.id)?.abort(); return; }
    if (msg.type === "prt/classify" && Array.isArray(msg.messages) && !tasks.has(msg.id)) {
      const controller = new AbortController();
      tasks.set(msg.id, controller);
      try { post({ type: "verre/prt-result", id: msg.id, text: await classify(msg.messages, controller.signal) }); }
      catch (error) { post({ type: "verre/prt-result", id: msg.id, error: String(error) }); }
      finally { tasks.delete(msg.id); }
      return;
    }
    if (msg.type !== "prt/input" || !composer) return;
    if (receipts.has(msg.id)) { const receipt = receipts.get(msg.id)!; if ("type" in receipt) post(receipt); return; }
    let text = typeof msg.text === "string" ? msg.text : "";
    const p = msg.passage;
    if (p && uuid.test(p.id) && typeof p.text === "string" && p.text.length <= 24000) {
      const link = "[PDF](#prt-source-" + p.id + ")";
      text += (text ? "\n\n" : "") + p.label + "\n\n" + p.text + "\n\n"
        + (msg.language === "zh-CN" ? "引用这段原文时，请保留链接 " : "When citing this passage, include ") + link;
    }
    receipts.set(msg.id, {});
    const receipt = { type: "verre/prt-receipt", id: msg.id, drafted: false, error: "" };
    try { receipt.drafted = await composer({ text, image: msg.image || "", context: msg.context || "", send: msg.send === true }); }
    catch (error) { receipt.error = String(error); }
    receipts.set(msg.id, receipt);
    if (receipts.size > 256) receipts.delete(receipts.keys().next().value!);
    post(receipt);
  });
}
