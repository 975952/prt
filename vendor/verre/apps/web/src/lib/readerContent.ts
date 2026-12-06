import type { ContentBlock } from "~/api/types";

export interface ReaderPassage {
  id: string;
  label: string;
  text: string;
  sourceId?: string;
}

export const readerSourceId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const isReaderPassage = (p: Partial<ReaderPassage> | null): p is ReaderPassage =>
  !!p && readerSourceId.test(p.id ?? "") && typeof p.label === "string" && typeof p.text === "string"
  && (!p.sourceId || readerSourceId.test(p.sourceId));

// Agents accept ordinary text/image blocks. Native histories may join adjacent
// text blocks. Keep a self-contained, round-trippable boundary around reader data.
const opening = '<prt-reader-context version="1" ';
const closing = "</prt-reader-context>";

export function readerContextBlock(pageText: string, pageImages: number, passages: ReaderPassage[], imageLabels: string[], summary: string) {
  const xml = document.implementation.createDocument(null, "prt-reader-context");
  const root = xml.documentElement;
  root.setAttribute("version", "1");
  root.setAttribute("page-images", String(pageImages));
  if (summary) root.setAttribute("summary", summary);
  const add = (name: string, value: string) => {
    const node = xml.createElement(name);
    node.textContent = value.replace(/[^\u{9}\u{a}\u{d}\u{20}-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/gu, " ");
    root.append("\n", node);
    return node;
  };
  for (const p of passages) {
    const node = add("selection", p.text);
    node.setAttribute("id", p.id);
    node.setAttribute("label", p.label);
    if (p.sourceId) {
      node.setAttribute("source", p.sourceId);
      add("citation", `When citing this passage, include [PDF](#prt-source-${p.sourceId})`);
    }
  }
  imageLabels.forEach((label, index) => {
    if (label) add("image-label", label).setAttribute("index", String(index));
  });
  if (pageText) add("document", pageText);
  root.append("\n");
  return (summary ? summary + "\n" : "") + new XMLSerializer().serializeToString(root);
}

// Older reader builds put generated citations in editable text. Only recognise a
// complete labelled passage and its exact citation footer when reopening one.
export function readLegacyPassages(text: string, passages: ReaderPassage[]) {
  if (!text.includes("[PDF](#prt-source-")) return text;
  const legacy = /(?:^|\n\n)([^\n]+? · p\. \d+(?:[–\d, ]*))\n\n([\s\S]*?)\n\n(?:When citing this passage, include |引用这段原文时，请保留链接 )\[PDF\]\(#prt-source-([\da-f-]{36})\)/gi;
  return text.replace(legacy, (all, label: string, quote: string, id: string) => {
    if (!readerSourceId.test(id)) return all;
    passages.push({ id, label, text: quote, sourceId: id });
    return "";
  });
}

export function splitReaderContent(content: ContentBlock[]) {
  const passages: ReaderPassage[] = [], imageLabels: string[] = [];
  let pageImages = 0;
  const visible: ContentBlock[] = [];
  for (const block of content) {
    if (block.type === "image" && pageImages > 0) { pageImages--; continue; }
    if (block.type !== "text") { visible.push(block); continue; }
    if (!block.text.trimEnd().endsWith(closing)) {
      if (visible.length + passages.length > 0 && /^Answer language: [^\n]+\n\nPDF: [^\n]+ · p\. \d+\/\d+(?:\n|$)/.test(block.text)) {
        pageImages = (block.text.match(/^Attached PDF page image \d+:/gm) ?? []).length;
        continue;
      }
      const text = readLegacyPassages(block.text, passages);
      if (text) visible.push(text === block.text ? block : { type: "text", text: text.trim() });
      continue;
    }
    const start = block.text.lastIndexOf(opening);
    const root = start >= 0 ? new DOMParser().parseFromString(block.text.slice(start), "application/xml").documentElement : null;
    if (root?.tagName !== "prt-reader-context") { visible.push(block); continue; }
    const summary = root.getAttribute("summary");
    const before = block.text.slice(0, start);
    const typed = (summary && before.endsWith(summary + "\n") ? before.slice(0, -summary.length - 1) : before).trimEnd();
    if (typed) visible.push({ type: "text", text: typed });
    for (const node of root.children) {
      if (node.tagName === "selection") {
        const p = { id: node.getAttribute("id") ?? "", sourceId: node.getAttribute("source") ?? undefined,
          label: node.getAttribute("label") ?? "", text: node.textContent ?? "" };
        if (isReaderPassage(p)) passages.push(p);
      } else if (node.tagName === "image-label") {
        const index = Number(node.getAttribute("index"));
        if (Number.isSafeInteger(index) && index >= 0 && index < content.length) imageLabels[index] = node.textContent ?? "";
      }
    }
    pageImages = Number(root.getAttribute("page-images")) || 0;
  }
  return { visible, passages, imageLabels };
}
