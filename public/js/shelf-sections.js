/** Library folder views: papers directly in the folder first, then one section per immediate subfolder.
 * Pure logic; safe to import from Node tests. */

/**
 * @param {Array<{folder?:string}>} papers papers already filtered to the folder scope (direct + nested)
 * @param {string} scope folder path ('' is the library root)
 * @param {{folderOrder?:string[], compareNames?:(a:string,b:string)=>number}} options
 *   folderOrder: library order of folder paths (used when compareNames is absent)
 * @returns {{direct:Array, sections:Array<{path:string,name:string,papers:Array}>}}
 */
export function shelfSections(papers, scope = '', { folderOrder = [], compareNames = null } = {}) {
  const prefix = scope ? `${scope}/` : '';
  const direct = [];
  const groups = new Map();
  for (const paper of papers || []) {
    const folder = paper?.folder || '';
    if (folder === scope || !folder.startsWith(prefix)) { direct.push(paper); continue; }
    const name = folder.slice(prefix.length).split('/')[0];
    if (!name) { direct.push(paper); continue; }
    const path = prefix + name;
    let group = groups.get(path);
    if (!group) groups.set(path, group = { path, name, papers: [] });
    group.papers.push(paper);
  }
  const rank = new Map(folderOrder.map((path, index) => [path, index]));
  const sections = [...groups.values()].sort((a, b) => {
    if (compareNames) return compareNames(a.name, b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const ra = rank.has(a.path) ? rank.get(a.path) : Infinity;
    const rb = rank.has(b.path) ? rank.get(b.path) : Infinity;
    return ra - rb || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  });
  return { direct, sections };
}

/** Durable collapse state for subfolder sections, keyed by full folder path. */
export function createSectionCollapse(storage, key = 'reader.shelfSections.collapsed.v1', limit = 500) {
  let collapsed = new Set();
  try {
    const rows = JSON.parse(storage?.getItem(key) || '[]');
    if (Array.isArray(rows)) collapsed = new Set(rows.filter(row => typeof row === 'string').slice(-limit));
  } catch { /* Storage can be disabled or corrupt; start expanded. */ }
  const save = () => {
    while (collapsed.size > limit) collapsed.delete(collapsed.values().next().value);
    try { storage?.setItem(key, JSON.stringify([...collapsed])); } catch { /* Keep in memory. */ }
  };
  return {
    has: path => collapsed.has(path),
    set(path, value) {
      if (value === collapsed.has(path)) return;
      if (value) collapsed.add(path); else collapsed.delete(path);
      save();
    },
    toggle(path) { this.set(path, !collapsed.has(path)); return collapsed.has(path); },
  };
}
