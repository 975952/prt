/** Decide whether a citation would repeat the text immediately before it.
 * Inputs are visible plain text from the current prose block, never HTML or the
 * whole answer. This affects only the extra displayed quote; callers retain the
 * original fragment on the citation button for source navigation and matching.
 */
function tokens(text, { literal = false } = {}) {
  const source = String(text || '').normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    // Separate CJK characters so an introductory phrase need not end in a space.
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, ' $1 ');
  const value = literal ? source : source.toLowerCase();
  // Decimal points, apostrophes and word hyphens are meaningful. Ellipses also
  // remain: omitted words must not count as an exact adjacent quotation.
  const pattern = literal
    ? /[\p{L}\p{N}]+(?:[.'-][\p{L}\p{N}]+)*|\.{2,}|…|[^\s]/gu
    : /[\p{L}\p{N}]+(?:[.'-][\p{L}\p{N}]+)*|\.{2,}|…|[-+*/=<>^_%]|[^\s\p{P}]/gu;
  return value.match(pattern) || [];
}

export function citationAlreadyVisible(beforeText, fragmentText) {
  const fragment = String(fragmentText || '').trim();
  const before = String(beforeText || '');
  if (!fragment || !before) return false;
  // Never interpret markup as prose or join distinct paragraphs. The caller
  // extracts one visible block; this also makes accidental misuse conservative.
  if (/<\/?[a-z][^>]*>/i.test(before + fragment) || /\n\s*\n/.test(fragment)) return false;
  const adjacent = before.split(/\n\s*\n/).at(-1);
  // Formula punctuation and symbol case can change meaning. Only prose gets
  // the light punctuation/case normalization used for ordinary quotations.
  const literal = /[=+*/<>^_$]|(?:^|\s)[-−]\s*\d/.test(fragment);
  const wanted = tokens(fragment, { literal });
  const preceding = tokens(adjacent, { literal });
  if (!wanted.length || wanted.length > preceding.length) return false;
  const start = preceding.length - wanted.length;
  return wanted.every((token, index) => token === preceding[start + index]);
}

/** Keep citation syntax inside code and existing links literal. The Markdown
 * renderer has already escaped their contents, so complete elements can be
 * parked while prose citations (including formatted quotations) are decorated.
 */
export function transformCitationHtml(html, transform) {
  const source = String(html || '');
  const saved = [];
  let prefix = '\uE100citation';
  while (source.includes(prefix)) prefix += '_';
  const parked = source.replace(/<(pre|code|a|button)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, raw => {
    const token = `${prefix}${saved.length}\uE101`;
    saved.push(raw); return token;
  });
  const restore = text => String(text || '').replace(new RegExp(`${prefix}(\\d+)\uE101`, 'g'), (raw, index) => saved[Number(index)] ?? raw);
  // A real prose citation may itself quote an inline code word. Its renderer
  // restores that fragment before deriving plain-text navigation attributes.
  return restore(transform(parked, restore));
}

function visibleText(node) {
  const copy = node.cloneNode(true);
  copy.querySelectorAll?.('.katex-mathml, .page-ref').forEach(element => element.remove());
  return copy.textContent || '';
}

function quoteLink(reference, content) {
  const button = reference.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'citation-quote-link';
  for (const name of ['data-page', 'data-page-end', 'data-paper', 'data-fragment', 'data-unverified', 'title']) {
    if (reference.hasAttribute(name)) button.setAttribute(name, reference.getAttribute(name));
  }
  button.append(...content);
  return button;
}

/** Many answers use a bold lead-in paragraph instead of a real heading. Such a
 * paragraph starts a new section just like an H1-H6 does, so its sources do not
 * travel to the end of the answer. Prose that merely begins in bold is not one.
 */
function isPseudoHeading(node) {
  if (node.nodeName !== 'P') return false;
  const parts = [...node.childNodes].filter(child => child.nodeType !== 3 || child.textContent.trim());
  if (!parts.length || !/^(STRONG|B)$/.test(parts[0].nodeName)) return false;
  if (parts.length === 1) return true;
  return parts.length === 2 && parts[1].nodeType === 3 && /^[:：]?$/.test(parts[1].textContent.trim());
}

/** Where a new citation group starts. 'paragraph' ends a group after every
 * top-level block; 'section' keeps whole sections together, delimited by real
 * headings, thematic breaks and bold pseudo-headings.
 */
export function citationGroupBreak(node, mode = 'section') {
  if (mode === 'paragraph') return true;
  return /^H[1-6]$/.test(node.nodeName) || node.nodeName === 'HR' || isPseudoHeading(node);
}

/** Rendered citations are collected after each section or paragraph, as the
 * 「引用显示」preference asks. The supplied HTML is already sanitized by the
 * Markdown renderer. Run this on complete answers only: streaming keeps its
 * cheap incremental rendering path, and 'inline' keeps every reference in place.
 */
export function compactCitationDisplay(html, { label = 'Sources', mode = 'section' } = {}) {
  if (mode === 'inline') return html;
  if (!String(html || '').includes('class="page-ref')) return html;
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const groups = [];
  let group = [];
  for (const node of [...holder.childNodes]) {
    if (group.length && citationGroupBreak(node, mode)) { groups.push(group); group = []; }
    group.push(node);
  }
  if (group.length) groups.push(group);
  for (const nodes of groups) {
    const references = nodes.flatMap(node => [...(node.querySelectorAll?.('.page-ref') || [])]);
    const sources = new Map(), quotedBlocks = new Map();
    for (const reference of references) {
      if (reference.closest('pre, code, .citation-sources')) continue;
      const block = reference.closest('p, li, blockquote, td, th');
      const fragment = reference.dataset.fragment || '';
      const inline = reference.nextElementSibling?.classList.contains('quote-inline') ? reference.nextElementSibling : null;
      if (inline && fragment) {
        const range = document.createRange();
        range.selectNodeContents(block || reference.parentElement);
        range.setEndBefore(reference);
        const before = visibleText(range.cloneContents());
        if (citationAlreadyVisible(before, fragment)) {
          inline.remove();
          if (block?.nodeName === 'P') quotedBlocks.set(block, reference);
        } else {
          const link = quoteLink(reference, [...inline.childNodes]);
          link.classList.add('quote-inline');
          inline.replaceWith(link);
        }
      }
      // A range remains one target; references to another paper never collapse
      // into the current paper even when their page numbers happen to agree.
      const end = reference.dataset.pageEnd || /p\.\d+[–-](\d+)/.exec(reference.textContent || '')?.[1] || reference.dataset.page;
      const key = JSON.stringify([reference.dataset.paper || '', reference.dataset.page, end]);
      let source = sources.get(key);
      if (!source) {
        source = { button: reference.cloneNode(true), fragments: [] };
        sources.set(key, source);
      } else if ((!source.button.dataset.fragment && fragment)
        || (source.button.dataset.unverified && !reference.dataset.unverified)) {
        source.button = reference.cloneNode(true);
      }
      if (fragment && !source.fragments.includes(fragment)) source.fragments.push(fragment);
      reference.remove();
    }
    for (const [block, reference] of quotedBlocks) {
      const text = visibleText(block), fragment = reference.dataset.fragment || '';
      // A complete quoted paragraph remains directly navigable without an
      // extra page label. Do not turn mixed prose or other controls into buttons.
      if (!block.querySelector('button, a, input') && citationAlreadyVisible(text, fragment)
        && citationAlreadyVisible(fragment, text)) block.replaceChildren(quoteLink(reference, [...block.childNodes]));
    }
    if (!sources.size) continue;
    const row = document.createElement('div');
    row.className = 'citation-sources';
    const caption = document.createElement('span');
    caption.className = 'citation-sources-label'; caption.textContent = label;
    row.append(caption);
    for (const { button, fragments } of sources.values()) {
      if (fragments.length) button.dataset.fragments = JSON.stringify(fragments);
      row.append(button);
    }
    const end = nodes.at(-1);
    holder.insertBefore(row, end.nextSibling);
    for (const node of nodes) {
      if (node.nodeName === 'P' && !node.textContent.trim() && !node.querySelector('img, svg, math, .katex')) node.remove();
    }
  }
  return holder.innerHTML;
}
