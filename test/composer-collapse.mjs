/** Collapsing composer rules, without a browser.
 * node test/composer-collapse.mjs
 */
import assert from 'node:assert/strict';
import { createComposerCollapse } from '../public/js/composer-collapse.js';

class Node extends EventTarget {
  constructor(doc, tag, { parent = null, control = false } = {}) {
    super();
    this.ownerDocument = doc; this.tag = tag; this.parent = parent; this.control = control;
    this.dataset = {}; this.openMenu = false; this.value = '';
    const classes = new Set();
    this.classList = { toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); }, contains: name => classes.has(name) };
  }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  closest(selector) {
    for (let n = this; n; n = n.parent) {
      if (selector.includes('.composer-row') && !selector.includes('button') && n.tag === 'row') return n;
      if (selector.includes('button') && n.control) return n;
    }
    return null;
  }
  querySelector() { return this.openMenu ? {} : null; }
  focus() {
    const doc = this.ownerDocument, previous = doc.activeElement;
    if (previous === this) return;
    doc.activeElement = this;
    previous?.emit('focusout', { relatedTarget: this });
    this.emit('focusin', {});
  }
  blur() { if (this.ownerDocument.activeElement !== this) return; this.ownerDocument.activeElement = this.ownerDocument.body; this.emit('focusout', { relatedTarget: null }); }
  emit(type, props = {}) {
    const event = new Event(type, { bubbles: false, cancelable: true });
    Object.assign(event, props);
    // Events bubble to the form in the real DOM; deliver to ancestors explicitly.
    for (let n = this; n; n = n.parent) { Object.defineProperty(event, 'target', { value: this, configurable: true }); n.dispatchEvent(event); }
    return event;
  }
}
const doc = new EventTarget();
doc.body = new Node(doc, 'body');
doc.activeElement = doc.body;
const form = new Node(doc, 'form', { parent: doc.body });
const row = new Node(doc, 'row', { parent: form });
const input = new Node(doc, 'textarea', { parent: row });
const button = new Node(doc, 'button', { parent: row, control: true });
const outside = new Node(doc, 'button', { parent: doc.body, control: true });
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
let pending = false, allowed = true;
const collapse = createComposerCollapse({ form, input, hasPending: () => pending, allowed: () => allowed });
const isCollapsed = () => form.classList.contains('composer-collapsed');

collapse.sync();
assert.equal(isCollapsed(), true, 'an idle, empty composer starts as a pill');
assert.equal(form.dataset.collapsed, 'true');

input.focus();
assert.equal(isCollapsed(), false, 'focus (including Tab) expands it');
outside.focus(); await tick();
assert.equal(isCollapsed(), true, 'leaving an empty composer collapses it');

row.emit('pointerdown');
assert.equal(isCollapsed(), false, 'pressing anywhere on the pill expands it');
assert.equal(doc.activeElement, input, 'pressing the pill focuses the textarea');
doc.dispatchEvent(new Event('pointerup'));

button.emit('pointerdown'); button.focus(); await tick();
assert.equal(isCollapsed(), false, 'moving focus to the composer\'s own button keeps it open');
doc.dispatchEvent(new Event('pointerup')); await tick();
assert.equal(isCollapsed(), false, 'still open while a composer control holds focus');

input.focus(); input.value = 'draft'; input.emit('input');
outside.focus(); await tick();
assert.equal(isCollapsed(), false, 'a non-empty draft never collapses');
input.value = '';

input.focus(); form.openMenu = true; outside.focus(); await tick();
assert.equal(isCollapsed(), false, 'an open menu inside the composer keeps it open');
form.openMenu = false;

input.focus(); pending = true; outside.focus(); await tick();
assert.equal(isCollapsed(), false, 'pending attachments keep it open');
pending = false; collapse.sync();
assert.equal(isCollapsed(), true, 'sync collapses once nothing is pending and focus is elsewhere');

const files = { types: ['Files'] };
form.emit('dragenter', { dataTransfer: files });
assert.equal(isCollapsed(), false, 'a file drag expands it');
await tick(); collapse.sync();
assert.equal(isCollapsed(), false, 'never collapses while files are dragged over it');
form.emit('dragleave', { dataTransfer: files }); await tick();
assert.equal(isCollapsed(), true, 'collapses again once the drag leaves without dropping');

button.emit('pointerdown'); button.focus();
assert.equal(isCollapsed(), true, 'a pill button keeps its place while pressed, so its click is not lost');
doc.dispatchEvent(new Event('pointerup')); await tick();
assert.equal(isCollapsed(), false, 'after the click lands, a composer button that holds focus expands it');
outside.focus(); await tick();
assert.equal(isCollapsed(), true);

input.value = 'restored draft'; collapse.sync();
assert.equal(isCollapsed(), false, 'a programmatically restored draft expands it');
input.value = '';
allowed = false; collapse.sync();
assert.equal(isCollapsed(), false, 'never collapses where it is not allowed (landing)');
allowed = true; collapse.sync();
collapse.destroy();
assert.equal(isCollapsed(), false, 'destroy restores the full composer');
console.log('composer-collapse: all checks passed');
