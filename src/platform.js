// What is different on Windows: the names of keys and of things, and the key that goes with letters.
// Everything else in the window is written for a Mac, and is turned into the other here.

const SITE = globalThis.location?.hostname === 'tauri.localhost';
export const isWindows = SITE || /Windows/.test(globalThis.navigator?.userAgent ?? '');

const KEYS = { '⌃': 'Ctrl', '⌘': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
const ORDER = ['Ctrl', 'Alt', 'Shift'];

/** "⇧⌘C" is "Ctrl+Shift+C" on Windows. */
export const winKeys = (text) =>
  text.replace(/([⌃⌘⌥⇧]+)([^\s)]?)/g, (_, signs, key) => {
    const names = [...new Set([...signs].map((sign) => KEYS[sign]))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    return [...names, ...(key ? [key] : [])].join('+');
  });

/** The names that Windows has for things. */
export const winWords = (text) =>
  winKeys(text)
    .replace(/\bFinder\b/g, 'Explorer')
    .replace(/\bBin\b/g, 'Recycle Bin')
    .replace(/\b([Tt])his Mac\b/g, '$1his PC')
    .replace(/\.zip\b/g, '.exe');

export const keys = isWindows ? winKeys : (text) => text;

/** For texts that name such things. Only what is written in the code changes, and not what is filled
 *  in: a file can be called "Bin" as well. */
export const say = (parts, ...values) => parts.map((part, i) => (isWindows ? winWords(part) : part) + (values[i] ?? '')).join('');

/** Where the files of the project and the video in Review come from. */
export const site = (name) => (isWindows ? `http://${name}.localhost` : `${name}://localhost`);

/** Ctrl does on Windows what ⌘ does on a Mac. So that is what the rest of the code gets to see. */
function swapKeys() {
  for (const { prototype } of [KeyboardEvent, MouseEvent]) {
    const [ctrl, meta] = ['ctrlKey', 'metaKey'].map((name) => Object.getOwnPropertyDescriptor(prototype, name));
    Object.defineProperty(prototype, 'ctrlKey', meta);
    Object.defineProperty(prototype, 'metaKey', ctrl);
  }
}

/** The texts in the page itself, before anything of a project is in them. */
function translate(root) {
  for (const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walker.nextNode(); ) {
    const { currentNode: node } = walker;
    const text = winWords(node.data);
    if (text !== node.data) node.data = text;
  }
  for (const element of root.querySelectorAll('[title]')) element.title = winWords(element.title);
}

if (isWindows && globalThis.document) {
  document.documentElement.dataset.system = 'windows';
  swapKeys();
  translate(document.body);
  // The menu of the browser can load the page again, and everything would be gone. In a text it is useful.
  addEventListener('contextmenu', (event) => {
    if (!event.target.closest?.('textarea, input, [contenteditable="true"]')) event.preventDefault();
  });
}
