// Downstream integration: PRT can insert a selected passage into the active
// Verre draft. There is intentionally no message that sends a turn or opens a file.
const candidate = new URLSearchParams(location.hash.slice(1)).get("prtOrigin");
function loopbackOrigin(value: string | null) {
  if (!value || window.parent === window) return null;
  try {
    const url = new URL(value);
    return url.origin === value && url.protocol === "http:" && !!url.port
      && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.origin !== location.origin ? url.origin : null;
  } catch { return null; }
}
const origin = loopbackOrigin(candidate);

if (origin) window.parent.postMessage({ type: "verre/prt-loaded" }, origin);

if (origin) document.addEventListener("click", event => {
  const link = event.target instanceof Element && event.target.closest("a");
  const match = link && /^#prt-source-([a-f0-9-]{36})$/.exec(link.getAttribute("href") || "");
  if (!match || !event.isTrusted) return;
  event.preventDefault();
  window.parent.postMessage({ type: "verre/prt-citation", id: match[1] }, origin);
}, true);

// The main module imports this before extracting and removing Verre's bootstrap hash.
export function attachPrtDraft(insert: (text: string) => void) {
  if (!origin) return;
  const inserted = new Set<string>();
  const message = (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== window.parent || event.data?.type !== "prt/draft") return;
    const text = event.data.text;
    if (typeof text !== "string" || !text.trim() || text.length > 24000) return;
    const id = event.data.id;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return;
    if (!inserted.has(id)) {
      const label = typeof event.data.label === "string" ? event.data.label.slice(0, 180) : "PDF";
      insert(label + "\n\n" + text + "\n\n" +
        (event.data.language === "zh-CN" ? "引用这段原文时，请保留链接 " : "When citing this passage, include ") +
        "[PDF](#prt-source-" + id + ").");
      inserted.add(id);
    }
    window.parent.postMessage({ type: "verre/prt-inserted", id }, origin);
  };
  window.addEventListener("message", message);
  window.parent.postMessage({ type: "verre/prt-draft-ready", ready: true }, origin);
  return () => {
    window.removeEventListener("message", message);
    window.parent.postMessage({ type: "verre/prt-draft-ready", ready: false }, origin);
  };
}
