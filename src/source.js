// Reads and changes a composition as text. The HTML file is the project itself, and people and AI
// agents write in it too. So a change touches only the characters it has to. Everything else, such
// as the layout of the file and the comments in it, stays as its author left it.

const words = (text) => new Set(text.split(' '));
const VOID = words('area base br col embed hr img input link meta source track wbr');
/** Elements that hold text only, whatever it looks like. */
const RAW = words('script style textarea title xmp noembed noframes');
/** An open element on the right ends when the tag on the left starts. Browsers do the same. */
const ENDS = {
  li: words('li'),
  dt: words('dt dd'),
  dd: words('dt dd'),
  option: words('option'),
  optgroup: words('option optgroup'),
  td: words('td th'),
  th: words('td th'),
  tr: words('td th tr'),
  tbody: words('td th tr thead tbody'),
  tfoot: words('td th tr tbody'),
};
const ENDS_P = words('address article aside blockquote details div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul');

/* Reading */

/**
 * Every element in the text, in the order of their start tags.
 *
 * Each one knows its place: `start` and `end` are the whole element, `head` is where its content
 * begins and `tail` where it ends, `last` is where a new attribute can go.
 */
export function parse(text) {
  const nodes = [];
  const root = { index: -1, tag: '', parent: null, children: [], attrs: [], start: 0, head: 0, tail: text.length, end: text.length };
  let current = root;
  let at = 0;

  const close = (node, tail, end) => {
    // Whatever is still open inside ends here too.
    for (let open = current; open !== node; open = open.parent) Object.assign(open, { tail, end: tail });
    Object.assign(node, { tail, end });
    current = node.parent;
  };

  for (;;) {
    at = text.indexOf('<', at);
    if (at < 0) break;
    if (text.startsWith('<!--', at)) {
      const end = text.indexOf('-->', at + 4);
      at = end < 0 ? text.length : end + 3;
      continue;
    }
    const ending = match(/<\/([a-zA-Z][^\s/>]*)[^>]*>/y, text, at);
    if (ending) {
      const tag = ending[1].toLowerCase();
      const after = at + ending[0].length;
      let open = current;
      while (open !== root && open.tag !== tag) open = open.parent;
      if (open !== root) close(open, at, after);
      at = after;
      continue;
    }
    const starting = match(/<([a-zA-Z][^\s/>]*)/y, text, at);
    if (!starting) {
      // A doctype, or a lone "<" in the text.
      const end = /[!?/]/.test(text[at + 1] ?? '') ? text.indexOf('>', at) : at;
      at = end < 0 ? text.length : end + 1;
      continue;
    }

    const tag = starting[1].toLowerCase();
    while (current !== root && (ENDS[tag]?.has(current.tag) || (current.tag === 'p' && ENDS_P.has(tag)))) close(current, at, at);
    const { attrs, last, head, slash } = attributes(text, at + starting[0].length);
    const node = { index: nodes.length, tag, parent: current, children: [], attrs, start: at, last, head, tail: head, end: head };
    nodes.push(node);
    current.children.push(node);
    at = head;
    if (VOID.has(tag) || (slash && drawing(node))) continue;
    if (RAW.has(tag)) {
      const rest = new RegExp(`</${tag}[^>]*>`, 'ig');
      rest.lastIndex = head;
      const end = rest.exec(text);
      node.tail = end?.index ?? text.length;
      at = node.end = end ? end.index + end[0].length : text.length;
      continue;
    }
    current = node;
  }
  if (current !== root) close(first(current), text.length, text.length);
  return { text, nodes, root };
}

function match(pattern, text, at) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** The outermost element that is still open. */
function first(node) {
  while (node.parent.parent) node = node.parent;
  return node;
}

/** Inside a drawing, `<path />` is a whole element. Elsewhere browsers ignore that slash. */
function drawing(node) {
  for (let one = node; one; one = one.parent) {
    if (one.tag === 'foreignobject') return false;
    if (one.tag === 'svg' || one.tag === 'math') return true;
  }
  return false;
}

function attributes(text, at) {
  const attrs = [];
  let last = at;
  for (;;) {
    at += match(/[\s/]*/y, text, at)[0].length;
    if (at >= text.length || text[at] === '>') break;
    const [whole, name, , value] = match(/([^\s/>=][^\s/>=]*|=[^\s/>=]*)(\s*=\s*("[^"]*"?|'[^']*'?|[^\s>]*))?/y, text, at);
    const quote = /^["']/.test(value ?? '') ? value[0] : '';
    const inside = quote ? value.slice(1, value.length > 1 && value.endsWith(quote) ? -1 : undefined) : (value ?? '');
    attrs.push({ name: name.toLowerCase(), value: decode(inside), quote, from: at, to: at + whole.length });
    at = last = at + whole.length;
  }
  return { attrs, last, head: Math.min(at + 1, text.length), slash: text[at - 1] === '/' };
}

const NAMED = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', times: '×', rarr: '→', larr: '←', euro: '€' };

export function decode(text) {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, number, hex, name) => {
    if (name) return NAMED[name] ?? whole;
    const code = number ? Number(number) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Text as it is written between tags. */
export const encode = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');

export const get = (node, name) => node.attrs.find((attr) => attr.name === name)?.value ?? null;
export const has = (node, name) => node.attrs.some((attr) => attr.name === name);
export const byId = (doc, id) => doc.nodes.find((node) => get(node, 'id') === id) ?? null;
export const lineOf = (doc, node) => doc.text.slice(0, node.start).split('\n').length;
export const innerOf = (doc, node) => doc.text.slice(node.head, node.tail);

export function* within(node) {
  for (const child of node.children) {
    yield child;
    yield* within(child);
  }
}

/** The words of an element with a new line for every `<br>`, or null when it holds anything else. */
export function plainText(doc, node) {
  if (VOID.has(node.tag) || RAW.has(node.tag) || node.children.some((child) => child.tag !== 'br')) return null;
  const inner = innerOf(doc, node).replace(/<!--.*?-->/gs, '');
  return decode(inner.replace(/\s+/g, ' ').replace(/ ?<br[^>]*> ?/gi, '\n')).trim();
}

/** The other way around: words from a text box, as HTML. */
export const fromPlainText = (text) => encode(text).replace(/\n/g, '<br />');

/* Changing. Each of these returns a list of small edits, all measured in the same text, so
   several can be collected and applied in one go. */

/** @param edits [{ from, to, text }] that do not overlap */
export function apply(text, edits) {
  const order = edits.map((edit, i) => ({ ...edit, i })).sort((a, b) => a.from - b.from || a.to - b.to || a.i - b.i);
  let result = '';
  let at = 0;
  for (const edit of order) {
    if (edit.from < at) throw new Error('Two changes to the same place.');
    result += text.slice(at, edit.from) + edit.text;
    at = edit.to;
  }
  return result + text.slice(at);
}

/** `null` takes an attribute away, an empty text leaves only its name (`muted`). */
export function setAttributes(doc, node, changes) {
  const edits = [];
  const { attrs } = node;
  // Files with one attribute per line get the new one on a line of its own.
  const gap = attrs.length > 1 ? doc.text.slice(attrs.at(-2).to, attrs.at(-1).from) : ' ';
  const space = /^\s*\n\s*$/.test(gap) ? gap : ' ';
  for (const [name, value] of Object.entries(changes)) {
    const old = attrs.find((attr) => attr.name === name.toLowerCase()); // viewBox is kept as viewbox
    const quote = old?.quote || '"';
    const written = value === '' ? name : `${name}=${quote}${quoted(String(value), quote)}${quote}`;
    if (value === null || value === undefined) {
      if (!old) continue;
      const before = attrs[attrs.indexOf(old) - 1]?.to ?? nameEnd(node);
      edits.push({ from: before, to: old.to, text: '' });
    } else if (!old) {
      edits.push({ from: node.last, to: node.last, text: space + written });
    } else if (old.value !== String(value)) {
      edits.push({ from: old.from, to: old.to, text: written });
    }
  }
  return edits;
}

const nameEnd = (node) => node.start + 1 + node.tag.length;
const quoted = (value, quote) => value.replace(/&/g, '&amp;').replaceAll(quote, quote === '"' ? '&quot;' : '&#39;');

export function setStyles(doc, node, changes) {
  const style = changeStyle(get(node, 'style') ?? '', changes);
  return setAttributes(doc, node, { style: style || null });
}

export const setInner = (doc, node, html) => (innerOf(doc, node) === html ? [] : [{ from: node.head, to: node.tail, text: html }]);

/** An element as text, moved to the left so it can be put anywhere. */
export function outer(doc, node) {
  return outdent(doc.text.slice(node.start, node.end), indentation(doc.text, node.start));
}

export function remove(doc, node) {
  const { text } = doc;
  const line = text.lastIndexOf('\n', node.start - 1) + 1;
  const alone = !text.slice(line, node.start).trim();
  const rest = match(/[ \t]*\r?\n/y, text, node.end);
  if (alone && rest) return [{ from: line, to: node.end + rest[0].length, text: '' }];
  return [{ from: node.start, to: node.end, text: '' }];
}

/** Puts an element inside `parent`: before the child `before`, or at the end when that is null. */
export function insert(doc, parent, before, html) {
  const { text } = doc;
  if (before) {
    const indent = indentation(text, before.start);
    return [{ from: before.start, to: before.start, text: `${reindent(html, indent)}\n${indent}` }];
  }
  const last = parent.children.at(-1);
  if (last) return [{ from: last.end, to: last.end, text: `\n${indentation(text, last.start)}${reindent(html, indentation(text, last.start))}` }];
  const indent = indentation(text, parent.start);
  const rest = text.slice(parent.head, parent.tail);
  const end = rest.trim() ? parent.tail : parent.head;
  return [{ from: end, to: parent.tail, text: `\n${indent}  ${reindent(html, `${indent}  `)}\n${indent}` }];
}

export function move(doc, node, parent, before) {
  if (before === node || (before && nextOf(node) === before) || (!before && parent.children.at(-1) === node)) return [];
  return [...remove(doc, node), ...insert(doc, parent, before, outer(doc, node))];
}

const nextOf = (node) => node.parent.children[node.parent.children.indexOf(node) + 1] ?? null;
const indentation = (text, at) => match(/[ \t]*/y, text, text.lastIndexOf('\n', at - 1) + 1)[0];
const outdent = (html, indent) => (indent ? html.replaceAll(`\n${indent}`, '\n') : html);
const reindent = (html, indent) => html.trim().replace(/\n(?=[^\n])/g, `\n${indent}`);

/* Styles, written as `left: 10px; color: red` */

/** What is written in a style attribute, piece by piece. */
export function parseStyle(css) {
  const list = [];
  const pattern = /(?:[^;"'(/]|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\((?:[^()"']|"[^"]*"|'[^']*'|\([^()]*\))*\)?|\/\*.*?\*\/|\/)+/gs;
  for (const { 0: piece, index } of css.matchAll(pattern)) {
    const colon = piece.indexOf(':');
    if (colon < 0) continue;
    const name = piece.slice(0, colon).replace(/\/\*.*?\*\//gs, '').trim();
    const value = piece.slice(colon + 1);
    const from = index + colon + 1 + (value.length - value.trimStart().length);
    list.push({ name: name.startsWith('--') ? name : name.toLowerCase(), value: value.trim(), start: index, from, to: from + value.trim().length });
  }
  return list;
}

export const styleOf = (node) => Object.fromEntries(parseStyle(get(node, 'style') ?? '').map(({ name, value }) => [name, value]));

/** `background` also sets the colour, so a colour written before it would have no effect. */
const COVERS = [
  [/^background-/, 'background'],
  [/^(font-|line-height$)/, 'font'],
  [/^border-(width|style|color)$/, 'border'],
  [/^(left|top|right|bottom)$/, 'inset'],
  [/^padding-/, 'padding'],
  [/^margin-/, 'margin'],
];

export function changeStyle(css, changes) {
  let result = css;
  for (const [name, value] of Object.entries(changes)) {
    const list = parseStyle(result);
    const old = list.findLast((one) => one.name === name);
    const cover = COVERS.find(([pattern]) => pattern.test(name))?.[1];
    const covered = old && list.some((one) => one.name === cover && one.start > old.start);
    const gone = value === null || value === undefined || value === '';
    if (old && !gone && !covered) {
      result = result.slice(0, old.from) + value + result.slice(old.to);
      continue;
    }
    for (const one of list.filter((each) => each.name === name).reverse()) {
      const end = result.indexOf(';', one.to);
      result = result.slice(0, one.start) + (end < 0 ? '' : result.slice(end + 1));
    }
    result = result.trim();
    if (gone) continue;
    if (result && !result.endsWith(';')) result += ';';
    result += `${result ? ' ' : ''}${name}: ${value}`;
  }
  return result.trim();
}

/* Keeping the picture on screen in step with the text */

/** The same page, with a number on every element so the editor can tell which one was clicked. */
export function annotate(doc, from = 0, to = doc.text.length) {
  const marked = doc.nodes.filter((node) => node.start >= from && node.end <= to);
  const edits = marked.map((node) => ({ from: nameEnd(node), to: nameEnd(node), text: ` data-os="${node.index}"` }));
  const clipped = edits.map((edit) => ({ ...edit, from: edit.from - from, to: edit.to - from }));
  return apply(doc.text.slice(from, to), clipped);
}

/** Attributes that only count when a page loads. */
const LOADED = words('data-composition-id data-width data-height data-fps data-composition-variables data-var-text data-var-src');
/** Elements that do something when a page loads, whatever is changed about them. */
const LOADERS = words('script link meta base title');

/**
 * What changed between two versions of a file, so the page can be patched without loading it again:
 *
 *   { index, attrs, inner }                  an element with other attributes or another content
 *   { at, come, html, parent, before }       new elements, `come` in all, counted from number `at`
 *   { at, gone }                             elements that left
 *
 * Null when only loading the page again will do: scripts changed, elements traded places, or things
 * came and went in several places.
 */
export function difference(before, after) {
  const count = after.nodes.length - before.nodes.length;
  const structure = count ? comeOrGo(before, after, count) : null;
  if (count ? !structure : traded(before, after)) return null;
  const changes = structure ? [structure] : [];
  const arrived = (index) => structure && 'come' in structure && index >= structure.at && index < structure.at + structure.come;
  const oldOf = (index) => before.nodes[structure && index >= structure.at ? index - count : index];
  let skip = -1; // everything inside an element that is replaced as a whole
  for (const [index, now] of after.nodes.entries()) {
    if (arrived(index)) continue;
    const old = oldOf(index);
    if (old.tag !== now.tag || (now.parent.index < 0 ? -1 : oldOf(now.parent.index).index) !== old.parent.index) return null;
    if (now.start < skip) continue;
    const change = { index };
    const names = new Set([...old.attrs, ...now.attrs].map((attr) => attr.name));
    for (const name of names) {
      if (get(old, name) === get(now, name)) continue;
      if (LOADED.has(name) || LOADERS.has(now.tag)) return null;
      (change.attrs ??= {})[name] = get(now, name);
    }
    const [was, is] = [ownText(before, old), ownText(after, now)];
    const bare = (text) => text.replace(/[\s\u0000]+/g, ' ').trim();
    if (was !== is && !(index === structure?.parent && bare(was) === bare(is))) {
      if (LOADERS.has(now.tag)) return null;
      change.inner = RAW.has(now.tag) ? innerOf(after, now) : annotate(after, now.head, now.tail);
      skip = now.end;
    }
    if (change.attrs || 'inner' in change) changes.push(change);
  }
  return changes.map((change) => ('gone' in change ? { at: change.at, gone: change.gone } : change));
}

const name = (node) => get(node, 'data-composition-id') ?? get(node, 'id');

/** True when elements traded places, such as layers in another order. */
function traded(before, after) {
  const names = new Set(after.nodes.map(name));
  return before.nodes.some((node, i) => name(node) && name(node) !== name(after.nodes[i]) && names.has(name(node)));
}

/** One place where elements came or went, or null when it takes more than that. */
function comeOrGo(before, after, count) {
  const [fewer, more] = count > 0 ? [before, after] : [after, before];
  const size = Math.abs(count);
  const head = (doc, node) => doc.text.slice(node.start, node.head);
  const same = (one, other) => one.tag === other.tag && one.parent.index === other.parent.index && (name(one) ? name(one) === name(other) : head(fewer, one) === head(more, other));
  let at = 0;
  while (at < fewer.nodes.length && same(fewer.nodes[at], more.nodes[at])) at++;
  const extra = more.nodes.slice(at, at + size);
  const outermost = extra.filter((node) => node.parent.index < at);
  const parent = outermost[0].parent;
  // Whole elements, next to each other, and none that does something when the page loads.
  if (parent.index < 0 || outermost.some((node) => node.parent !== parent) || extra.some(({ tag }) => LOADERS.has(tag) || tag === 'style')) return null;
  if (extra.includes(more.nodes[at + size]?.parent)) return null;
  if (count < 0) return { at, gone: size, parent: parent.index };
  const next = parent.children[parent.children.indexOf(outermost.at(-1)) + 1];
  return { at, come: size, html: annotate(after, outermost[0].start, outermost.at(-1).end), parent: parent.index, before: next?.index ?? null };
}

/**
 * Where the elements of one version are in the next one, as a map from old to new numbers. So what
 * is selected stays selected, also when an agent has changed the file in the meantime.
 */
export function follow(before, after) {
  const [old, now] = [before.nodes, after.nodes];
  const head = (doc, node) => doc.text.slice(node.start, node.head);
  const same = (one, other) => one.tag === other.tag && (name(one) ? name(one) === name(other) : !name(other) && head(before, one) === head(after, other));
  const found = new Map();
  let first = 0;
  while (first < old.length && first < now.length && same(old[first], now[first])) found.set(first, first++);
  let last = 1;
  for (; old.length - last >= first && now.length - last >= first && same(old.at(-last), now.at(-last)); last++) found.set(old.length - last, now.length - last);
  const rest = now.slice(first, now.length - last + 1);
  for (const node of old.slice(first, old.length - last + 1)) {
    const text = before.text.slice(node.start, node.end);
    const match = name(node) ? rest.find((one) => name(one) === name(node)) : rest.find((one) => one.tag === node.tag && after.text.slice(one.start, one.end) === text);
    // With as many elements as before, something in the middle was only written differently.
    const place = match ?? (old.length === now.length && now[node.index].tag === node.tag ? now[node.index] : null);
    if (place) found.set(node.index, place.index);
  }
  return found;
}

/** The text right inside an element, without what its children hold. */
function ownText(doc, node) {
  let text = '';
  let at = node.head;
  for (const child of node.children) {
    text += `${doc.text.slice(at, child.start)}\u0000`;
    at = child.end;
  }
  text += doc.text.slice(at, node.tail);
  return RAW.has(node.tag) ? text : text.replace(/\s+/g, ' ');
}
