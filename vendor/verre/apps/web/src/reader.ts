import { client } from "./api/client";
import type { ContentBlock } from "./api/types";
import { getPrefs, resolvedLanguage, resolveSavedAgentOptions } from "./state/prefs";
import { translate } from "./i18n";
import { actions, useStore } from "./state/store";
import { type ReaderPassage, readerContextBlock, readerSourceId as uuid } from "./lib/readerContent";
import { readerOrigin } from "./lib/readerHost";
import { readerAgentId } from "./state/reader-ai";

export { readerOrigin };
const post = (message: object) => { if (readerOrigin) parent.postMessage(message, readerOrigin); };
type Context = { text?: string; images?: string[]; error?: string };
const requests = new Map<string, (context?: Context) => void>();
const receipts = new Map<string, object>();
const tasks = new Map<string, AbortController>();
type Input = { text: string; image: string; imageLabel: string; passage?: ReaderPassage; send: boolean; context?: Context };
type ReaderComposer = (input: Input) => Promise<boolean>;
let composer: ReaderComposer | null = null;
type Capture = { image: string; imageLabel: string };
let captureState = { available: false, active: false };
let captureRequest: { id: string; composer: ReaderComposer; attach: (capture: Capture) => void } | null = null;
const captureListeners = new Set<() => void>();
const imagePattern = /^data:(image\/(?:png|jpeg|webp));base64,/;
export function readerImage(url: string) {
  const prefix = imagePattern.exec(url);
  return prefix ? { mimeType: prefix[1]!, data: url.slice(prefix[0].length), url } : null;
}

export function attachReaderComposer(callback: NonNullable<typeof composer>) {
  composer = callback;
  post({ type: "verre/prt-draft-ready", ready: true });
  return () => {
    if (composer === callback) {
      composer = null;
      if (captureRequest?.composer === callback) captureRequest = null;
      post({ type: "verre/prt-draft-ready", ready: false });
    }
  };
}

export const getReaderCaptureState = () => captureState;
export function subscribeReaderCaptureState(listener: () => void) {
  captureListeners.add(listener);
  return () => { captureListeners.delete(listener); };
}
export function requestReaderCapture(attach: (capture: Capture) => void) {
  if (!readerOrigin || !composer || !captureState.available || captureState.active) return;
  const id = crypto.randomUUID();
  captureRequest = { id, composer, attach };
  post({ type: "verre/prt-capture", id });
}
export function cancelReaderCapture() {
  if (!readerOrigin || !captureState.available || !captureState.active) return;
  captureRequest = null;
  post({ type: "verre/prt-capture-cancel" });
}

export function appendContext(content: ContentBlock[], context: Context | undefined, imageInput: boolean, agentName: string,
  passages: ReaderPassage[], imageLabels: string[]) {
  if (context?.error) throw new Error(context.error);
  const images = context?.images ?? [];
  if (!context?.text && !images.length && !passages.length && !imageLabels.some(Boolean)) return content;
  const lang = resolvedLanguage(getPrefs().language ?? "system");
  const summary = content.some(b => b.type === "text") ? "" : passages[0]?.label || imageLabels.find(Boolean) || translate(lang, "item.image");
  const result: ContentBlock[] = [...content, { type: "text", text: readerContextBlock(context?.text ?? "", images.length, passages, imageLabels, summary) }];
  if (images.length && !imageInput) throw new Error(translate(lang, "composer.noImages", { agent: agentName }));
  for (const raw of images) {
    const image = readerImage(raw);
    if (!image) throw new Error(translate(lang, "composer.attachFailed"));
    result.push({ type: "image", data: image.data, mimeType: image.mimeType, uri: null });
  }
  return result;
}

export function withReaderContext(content: ContentBlock[], imageInput: boolean, agentName: string,
  passages: ReaderPassage[], imageLabels: string[]): Promise<ContentBlock[]> {
  if (!readerOrigin) return Promise.resolve(appendContext(content, undefined, imageInput, agentName, passages, imageLabels));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const finish = (context?: Context) => {
      clearTimeout(timer); requests.delete(id);
      try { resolve(appendContext(content, context, imageInput, agentName, passages, imageLabels)); } catch (error) { reject(error); }
    };
    const timer = setTimeout(() => finish({ error: translate(resolvedLanguage(getPrefs().language ?? "system"), "reader.pageTimeout") }), 30000);
    requests.set(id, finish);
    const text = content.find(block => block.type === "text")?.text || "";
    const sourceId = passages.find(p => p.sourceId)?.sourceId ?? text.match(/\[PDF\]\(#prt-source-([\da-f-]{36})\)/i)?.[1];
    post({ type: "verre/prt-context", id, question: text, sourceId, hasUserImage: content.some(block => block.type === "image") });
  });
}

// Classification uses its own native thread so it cannot change the visible conversation or draft.
async function classify(messages: { content: string | { type: string; text?: string; image_url?: { url: string } }[] }[], signal: AbortSignal) {
  const [config, { agents }] = await Promise.all([
    client().request("reader.settings", {}),
    client().request("agents.list", {}),
  ]);
  const id = readerAgentId(config);
  const agent = agents.find(a => a.id === id && a.installed && !a.error && a.auth.state !== "required");
  const t = (key: Parameters<typeof translate>[1]) => translate(resolvedLanguage(getPrefs().language ?? "system"), key);
  if (!agent) throw new Error(t("reader.aiNeedsSetup"));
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
        throw new Error(t("reader.aiNoResponse"));
      }
      if (state.thread.status === "awaiting_input") throw new Error(t("reader.aiAgentAction"));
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
    if (event.key === "Escape" && captureState.active) {
      event.preventDefault();
      cancelReaderCapture();
      return;
    }
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]'))
      post({ type: "verre/prt-back" });
  });
  window.addEventListener("message", async event => {
    if (event.origin !== readerOrigin || event.source !== parent) return;
    const msg = event.data;
    if (msg?.type === "prt/theme") {
      const theme = msg.theme;
      const root = document.documentElement;
      root.classList.toggle("dark", theme?.dark === true);
      const colors = theme?.colors;
      const colorVariables: Record<string, unknown> = {
        "--background": colors?.background,
        "--foreground": colors?.foreground,
        "--card": colors?.surface,
        "--card-foreground": colors?.foreground,
        "--popover": colors?.surface,
        "--popover-foreground": colors?.foreground,
        "--primary": colors?.primary,
        "--primary-foreground": colors?.primaryForeground,
        "--secondary": colors?.chrome,
        "--secondary-foreground": colors?.foreground,
        "--muted": colors?.chrome,
        "--muted-foreground": colors?.muted,
        "--accent": colors?.selected,
        "--accent-foreground": colors?.foreground,
        "--border": colors?.border,
        "--input": colors?.border,
        "--ring": colors?.primary,
        "--sidebar": colors?.chrome,
        "--sidebar-foreground": colors?.foreground,
        "--sidebar-border": colors?.border,
        "--surface-raised": colors?.surface,
        "--message-surface": colors?.selected,
        "--message-foreground": colors?.foreground,
        "--message-action": colors?.primary,
        "--message-action-foreground": colors?.primaryForeground,
        "--message-action-hover": colors?.selected,
        "--font-sans": theme?.fontFamily,
      };
      for (const [name, value] of Object.entries(colorVariables)) {
        if (typeof value === "string" && value.length > 0 && value.length <= 320) root.style.setProperty(name, value);
      }
      return;
    }
    if (msg?.type === "prt/capture-state") {
      const available = msg.available === true, active = msg.active === true;
      if (!available || !active) captureRequest = null;
      if (available !== captureState.available || active !== captureState.active) {
        captureState = { available, active };
        for (const listener of captureListeners) listener();
      }
      return;
    }
    if (msg?.type === "prt/capture-result") {
      if (!captureRequest || captureRequest.id !== msg.id) return;
      const { composer: target, attach } = captureRequest;
      captureRequest = null;
      if (target === composer && typeof msg.image === "string" && typeof msg.imageLabel === "string") {
        attach({ image: msg.image, imageLabel: msg.imageLabel });
      }
      return;
    }
    if (msg?.type === "prt/capture-cancelled") {
      captureRequest = null;
      return;
    }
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
    const text = typeof msg.text === "string" ? msg.text : "";
    const p = msg.passage;
    const passage: ReaderPassage | undefined = p && typeof p.text === "string" && typeof p.label === "string"
      ? { id: msg.id, text: p.text, label: p.label, sourceId: uuid.test(p.id) ? p.id : undefined } : undefined;
    receipts.set(msg.id, {});
    const receipt = { type: "verre/prt-receipt", id: msg.id, drafted: false, error: "" };
    try { receipt.drafted = await composer({ text, passage, image: msg.image || "", imageLabel: msg.imageLabel || "",
      context: msg.context || undefined, send: msg.send === true }); }
    catch (error) { receipt.error = error instanceof Error ? error.message : String(error); }
    receipts.set(msg.id, receipt);
    if (receipts.size > 256) receipts.delete(receipts.keys().next().value!);
    post(receipt);
  });
}
