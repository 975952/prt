/**
 * Gemini-style collapsing composer: while nobody is using it, the chat input
 * shrinks into a single-line rounded pill; it expands again on focus, click,
 * keyboard Tab or a file drag. Presentation lives in CSS (`.composer-collapsed`)
 * so the transition can be turned off for reduced motion.
 *
 * It only collapses when doing so cannot hide anything the user is working on:
 * an empty draft, no pending attachments, no open menu or popover, no file drag
 * in progress, and focus has really left the composer (pressing one of its own
 * buttons never collapses it).
 */

// Checked one by one: an engine without :popover-open must not disable the rest.
const OPEN_INSIDE = [
  '[aria-expanded="true"]',
  'details[open]',
  '.scope-menu:not(.hidden)',
  '[popover]:popover-open',
  '.menu:not(.hidden)',
  '.dropdown:not(.hidden)',
];

function hasOpenMenu(form) {
  for (const selector of OPEN_INSIDE) {
    try { if (form.querySelector(selector)) return true; } catch { /* selector unsupported by this engine */ }
  }
  return false;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.form      the composer root (#composer)
 * @param {HTMLTextAreaElement} options.input
 * @param {() => boolean} [options.hasPending]   extra app state that keeps it open (attachments, batches…)
 * @param {() => boolean} [options.allowed]      false where the composer must stay full size (e.g. landing)
 * @param {() => void} [options.onChange]        called after the collapsed state changes
 */
export function createComposerCollapse({ form, input, hasPending = () => false, allowed = () => true, onChange = () => {} } = {}) {
  if (!form || !input) return { sync() {}, expand() {}, collapse() {}, get collapsed() { return false; }, destroy() {} };
  const doc = form.ownerDocument || document;
  let collapsed = false, dragDepth = 0, pressing = false, timer = 0;

  const focusedInside = () => {
    const active = doc.activeElement;
    return !!active && active !== doc.body && form.contains(active);
  };
  /** Everything that must keep the composer at full size. */
  function busy() {
    if (String(input.value || '').trim()) return true;
    if (dragDepth > 0 || pressing) return true;
    if (focusedInside()) return true;
    if (hasOpenMenu(form)) return true;
    try { if (hasPending()) return true; } catch { return true; }
    return false;
  }
  function set(next) {
    if (next === collapsed) return;
    collapsed = next;
    form.classList.toggle('composer-collapsed', collapsed);
    form.dataset.collapsed = collapsed ? 'true' : 'false';
    try { onChange(collapsed); } catch { /* presentation only */ }
  }
  function expand() { set(false); }
  function collapse() {
    if (!allowed() || busy()) return false;
    set(true);
    return true;
  }
  /** Re-evaluate after programmatic changes (draft restored, attachment added, view switched). */
  function sync() {
    if (!allowed()) { set(false); return; }
    if (busy()) set(false);
    else if (!collapsed && !focusedInside()) set(true);
  }

  const schedule = () => {
    clearTimeout(timer);
    // focusout fires before the next element receives focus; wait for it.
    timer = setTimeout(() => { timer = 0; collapse(); }, 0);
  };
  const CONTROL = 'button, a, input, select, textarea, label, summary, img, [role="button"], [contenteditable]';
  let claimPress = false, deferExpand = false;
  const onFocusIn = () => {
    clearTimeout(timer);
    // A pressed pill button keeps its place until its click lands (see onPointerUp).
    if (!deferExpand) expand();
  };
  const onFocusOut = event => {
    if (event.relatedTarget && form.contains(event.relatedTarget)) return;
    schedule();
  };
  const onPointerDown = event => {
    pressing = true;
    clearTimeout(timer);
    if (!collapsed) return;
    const control = event.target.closest?.(CONTROL);
    if (control && control !== input) {
      // Expanding now would move the button away before pointerup, and the
      // browser would then deliver the click to the form instead of the button.
      deferExpand = true;
      return;
    }
    expand();
    // Anywhere else on the pill means "type here".
    if (!control) {
      claimPress = true;
      input.focus({ preventScroll: true });
    }
  };
  // The press's default mousedown would blur the textarea we just focused.
  const onMouseDown = event => { if (claimPress) { claimPress = false; event.preventDefault(); } };
  const onPointerUp = () => {
    claimPress = false;
    if (!pressing) return;
    pressing = false;
    if (deferExpand) {
      deferExpand = false;
      // After the click has run: stay open only if the user is still in the composer.
      setTimeout(() => { if (focusedInside()) expand(); else collapse(); }, 0);
      return;
    }
    if (!focusedInside()) schedule();
  };
  const onClick = event => {
    if (event.target.closest?.(CONTROL) || !event.target.closest?.('.composer-row')) return;
    if (doc.activeElement !== input) input.focus({ preventScroll: true });
  };
  const isFileDrag = event => [...(event.dataTransfer?.types || [])].includes('Files');
  const onDragEnter = event => { if (!isFileDrag(event)) return; dragDepth += 1; expand(); };
  const onDragLeave = event => {
    if (!isFileDrag(event) || dragDepth === 0) return;
    dragDepth -= 1;
    if (!dragDepth) schedule();
  };
  const onDragEnd = () => { if (!dragDepth) return; dragDepth = 0; schedule(); };

  form.addEventListener('focusin', onFocusIn);
  form.addEventListener('focusout', onFocusOut);
  form.addEventListener('pointerdown', onPointerDown);
  form.addEventListener('mousedown', onMouseDown);
  form.addEventListener('click', onClick);
  form.addEventListener('dragenter', onDragEnter);
  form.addEventListener('dragleave', onDragLeave);
  form.addEventListener('drop', onDragEnd);
  doc.addEventListener('pointerup', onPointerUp, true);
  doc.addEventListener('pointercancel', onPointerUp, true);
  doc.addEventListener('dragend', onDragEnd, true);
  doc.addEventListener('drop', onDragEnd, true);
  input.addEventListener('input', () => { if (String(input.value || '').trim()) expand(); });

  return {
    sync, expand, collapse,
    get collapsed() { return collapsed; },
    destroy() {
      clearTimeout(timer);
      form.removeEventListener('focusin', onFocusIn);
      form.removeEventListener('focusout', onFocusOut);
      form.removeEventListener('pointerdown', onPointerDown);
      form.removeEventListener('mousedown', onMouseDown);
      form.removeEventListener('click', onClick);
      form.removeEventListener('dragenter', onDragEnter);
      form.removeEventListener('dragleave', onDragLeave);
      form.removeEventListener('drop', onDragEnd);
      doc.removeEventListener('pointerup', onPointerUp, true);
      doc.removeEventListener('pointercancel', onPointerUp, true);
      doc.removeEventListener('dragend', onDragEnd, true);
      doc.removeEventListener('drop', onDragEnd, true);
      set(false);
    },
  };
}
