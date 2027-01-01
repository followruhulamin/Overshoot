// The Script tab: Markdown files, where a project starts. What is written here is the first thing
// an AI agent reads.

import { markdown, speakingTime } from './markdown.js';
import { address } from './page.js';
import { say } from './platform.js';
import { fileAt, nameOf, onFiles, project, refreshFiles } from './project.js';
import { briefing, fileName } from './setup.js';
import { SharedText } from './shared.js';
import { register } from './shell.js';
import { $, ask, askName, icon, invoke, isTyping, make, menu, remember, remembered, toast } from './ui.js';

const area = $('script-text');
const paper = $('script-paper');
let open = null; // the SharedText that is in the text box
let turn = 0;

const isText = ({ path }) => /\.(md|markdown|txt)$/i.test(path);
/** Scripts first, then the other texts of the project. Reviews are about videos and live elsewhere. */
const texts = () => project.files.filter((file) => isText(file) && !/^(review|render)\//.test(file.path)).sort((a, b) => b.path.startsWith('script/') - a.path.startsWith('script/') || a.path.localeCompare(b.path, undefined, { numeric: true }));
const papers = () => project.files.filter((file) => file.kind === 'script' && !isText(file) && file.path.startsWith('script/'));

/* Files */

export async function openText(path) {
  const now = ++turn;
  await open?.save();
  const file = await SharedText.open(path, { outside: takeOver, failed: toast });
  if (now !== turn) return;
  open = file;
  area.value = file.text;
  area.scrollTop = 0;
  area.setSelectionRange(0, 0);
  remember(`script:${project.path}`, path);
  render();
  renderPaper();
}

/** Somebody else wrote in this file. The place of the cursor is kept as well as it can be. */
function takeOver(theirs, mine) {
  const { selectionStart, scrollTop } = area;
  const before = area.value;
  area.value = theirs;
  let same = 0;
  while (same < selectionStart && before[same] === theirs[same]) same++;
  const place = same === selectionStart ? same : Math.max(theirs.length - (before.length - selectionStart), 0);
  if (document.activeElement === area) area.setSelectionRange(place, place);
  area.scrollTop = scrollTop;
  if (mine !== null) {
    toast('Somebody else changed this text at the same moment. Theirs is shown now.', () => {
      area.value = mine;
      typed();
    }, 'Use mine');
  }
  renderPaper();
}

export const save = () => open?.save();

export function close() {
  turn++;
  open = null;
  area.value = '';
}

function render() {
  const item = (file) => {
    const button = make('button', { type: 'button', className: file.path === open?.path ? 'on' : '', title: file.path, onclick: () => (isText(file) ? openText(file.path) : invoke('open_file', { path: file.path })).catch(toast) }, icon(isText(file) ? 'script' : 'file', 14), make('span', { className: 'label' }, nameOf(file.path)));
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      menu({ x: event.clientX, y: event.clientY }, [
        { label: say`Show in Finder`, act: () => invoke('reveal_file', { path: file.path }).catch(toast) },
        { label: 'Rename…', off: !file.path.startsWith('script/'), act: () => rename(file).catch(toast) },
        null,
        { label: say`Move to Bin`, danger: true, off: !file.path.startsWith('script/'), act: () => bin(file).catch(toast) },
      ]);
    });
    return button;
  };
  const [scripts, others] = [[...texts().filter(({ path }) => path.startsWith('script/')), ...papers()], texts().filter(({ path }) => !path.startsWith('script/'))];
  $('script-files').replaceChildren(...scripts.map(item), ...(others.length ? [make('h4', {}, 'Other texts'), ...others.map(item)] : []));
  $('script-empty').hidden = Boolean(open);
  $('script-body').hidden = !open;
  document.body.dataset.reading = remembered('reading', 'both');
  for (const button of document.querySelectorAll('#script-look button')) button.ariaPressed = String(button.dataset.look === document.body.dataset.reading);
}

async function rename(file) {
  const ending = /\.[^.]*$/.exec(file.path)?.[0] ?? '';
  const name = await askName({ title: 'Rename text', label: 'Name', value: nameOf(file.path).slice(0, -ending.length || undefined), yes: 'Rename' });
  if (!name) return;
  if (open?.path === file.path) await open.save();
  const path = await invoke('rename_file', { path: file.path, name: name + ending });
  await refreshFiles([path]);
  if (open?.path === file.path) await openText(path);
  render();
}

async function bin(file) {
  const answer = await ask({ title: say`Move ${nameOf(file.path)} to the Bin?`, text: say`You can take it out of the Bin again in Finder.`, yes: say`Move to Bin`, no: 'Keep it' });
  if (answer !== 'yes') return;
  if (open?.path === file.path) close();
  await invoke('trash_file', { path: file.path });
  await refreshFiles([file.path]);
  const next = texts()[0];
  if (!open && next) await openText(next.path);
  render();
}

/* Reading */

function renderPaper() {
  const text = area.value;
  const { words, seconds } = speakingTime(text);
  $('script-count').textContent = words ? `${words} words, about ${seconds < 60 ? `${Math.max(Math.round(seconds), 1)} s` : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')} min`} to say` : '';
  if (document.body.dataset.reading === 'write') return;
  const folder = open?.path.split('/').slice(0, -1).join('/');
  const picture = (path) => {
    if (/^[a-z]+:/i.test(path)) return ''; // only pictures of the project itself
    const plain = decodeURI(path).replace(/^\.?\//, '');
    return address(fileAt(plain) ? plain : new URL(plain, `file:///${folder}/`).pathname.slice(1));
  };
  paper.innerHTML = markdown(text, { image: picture });
}

/** A click on a check box in the finished text puts the mark in the file. */
paper.addEventListener('click', (event) => {
  const task = event.target.closest('li.task');
  if (!task || event.target.closest('a')) return;
  const number = [...paper.querySelectorAll('li.task')].indexOf(task);
  const boxes = [...area.value.matchAll(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(?=\]\s)/gm)];
  const box = boxes[number];
  if (!box) return;
  const at = box.index + box[1].length;
  area.setRangeText(box[2] === ' ' ? 'x' : ' ', at, at + 1);
  typed();
});

/* Writing */

let drawing = 0;
function typed() {
  open?.write(area.value, 400);
  clearTimeout(drawing);
  drawing = setTimeout(renderPaper, 120);
}
area.addEventListener('input', typed);

/** Types text the way a person would, so ⌘Z takes it back. Nothing for an answer deletes. */
function type(text) {
  area.focus();
  closeStep();
  if (text) document.execCommand('insertText', false, text);
  else document.execCommand('delete');
  closeStep();
}

/** Ends a step of ⌘Z. Otherwise it would take back what was typed before and after as well. */
function closeStep() {
  const { selectionStart, selectionEnd } = area;
  document.execCommand('unselect');
  area.setSelectionRange(selectionStart, selectionEnd);
}

/** Puts signs around what is selected, or takes them away again. */
function wrap(sign) {
  const { selectionStart: from, selectionEnd: to, value } = area;
  const size = sign.length;
  let stars = 0; // on both sides: one is italic, two are bold, three are both
  while (value[from - 1 - stars] === '*' && value[to + stars] === '*') stars++;
  if (size === 1 ? stars % 2 : stars >= 2) {
    area.setSelectionRange(from - size, to + size);
    type(value.slice(from, to));
    return area.setSelectionRange(from - size, to - size);
  }
  type(sign + value.slice(from, to) + sign);
  area.setSelectionRange(from + size, to + size);
}

/** Puts a sign in front of every line that is selected, or takes it away again. */
function lines(sign) {
  const { selectionStart, selectionEnd, value } = area;
  const from = value.lastIndexOf('\n', selectionStart - 1) + 1;
  const end = value.indexOf('\n', selectionEnd);
  const to = end < 0 ? value.length : end;
  const old = value.slice(from, to).split('\n');
  const bare = (line) => line.replace(/^(\s*)(?:#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )/, '$1');
  const on = old.every((line) => line.startsWith(sign));
  const next = old.map((line) => (on ? line.slice(sign.length) : sign + bare(line).trimStart())).join('\n');
  area.setSelectionRange(from, to);
  type(next);
  area.setSelectionRange(old.length > 1 ? from : from + next.length, from + next.length);
}

const TOOLS = {
  heading: () => lines('## '),
  bold: () => wrap('**'),
  italic: () => wrap('*'),
  list: () => lines('- '),
  task: () => lines('- [ ] '),
  table: () => {
    const start = area.value.slice(0, area.selectionStart);
    type(`${!start || start.endsWith('\n\n') ? '' : start.endsWith('\n') ? '\n' : '\n\n'}| Time | What we hear | What we see |\n| --- | --- | --- |\n| 0:00 |  |  |\n`);
  },
};
for (const button of document.querySelectorAll('#script-tools [data-tool]')) {
  button.addEventListener('mousedown', (event) => event.preventDefault()); // the text stays in focus
  button.onclick = () => TOOLS[button.dataset.tool]();
}
for (const button of document.querySelectorAll('#script-look button')) {
  button.onclick = () => {
    remember('reading', button.dataset.look);
    render();
    renderPaper();
  };
}

area.addEventListener('keydown', (key) => {
  if (key.isComposing) return;
  if (key.metaKey && !key.shiftKey && !key.altKey && (key.key === 'b' || key.key === 'i')) {
    key.preventDefault();
    return wrap(key.key === 'b' ? '**' : '*');
  }
  const { selectionStart: from, selectionEnd: to, value } = area;
  const start = value.lastIndexOf('\n', from - 1) + 1;
  const line = value.slice(start, from);
  if (key.key === 'Tab') {
    key.preventDefault();
    if (!key.shiftKey) return type('  ');
    if (value.slice(start, start + 2) === '  ') {
      area.setSelectionRange(start, start + 2);
      type('');
      area.setSelectionRange(Math.max(from - 2, start), Math.max(to - 2, start));
    }
    return;
  }
  if (key.key !== 'Enter' || key.shiftKey || key.metaKey || from !== to) return;
  // A list goes on by itself, and stops after an empty line in it.
  const item = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) )(.*)$/.exec(line);
  if (!item) return;
  key.preventDefault();
  if (!item[5].trim()) {
    area.setSelectionRange(start, from);
    return type('');
  }
  const sign = item[3] ? `${Number(item[3]) + 1}${item[4]} ` : item[2].replace(/\[[xX]\]/, '[ ]');
  type(`\n${item[1]}${sign}`);
});

/* New texts, and handing one to an agent */

async function add() {
  const name = await askName({ title: 'New text', label: 'Name', value: 'Notes', yes: 'Create' });
  if (!name) return;
  try {
    const path = await invoke('make_file', { path: `script/${fileName(name)}.md`, text: `# ${name}\n\n` });
    await refreshFiles([path]);
    await openText(path);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  } catch (error) {
    toast(error);
  }
}
$('script-new').onclick = $('script-first').onclick = add;

$('script-hand').onclick = () => {
  const path = open?.path ?? 'script/script.md';
  const copy = async (task) => {
    await open?.save();
    await invoke('copy_text', { text: briefing(project.path, task) });
    toast('Copied. Paste it into Claude or any other AI agent.');
  };
  menu($('script-hand'), [
    { label: 'Make the video from this', act: () => copy(`Then read ${path} and make the video it describes in ${project.main}.`) },
    { label: 'Update the video to match this', act: () => copy(`I changed ${path}. Read it again and bring the video in ${project.main} in line with it. Leave everything else the way it is.`) },
    { label: 'Help me write this', act: () => copy(`Then read ${path} and help me finish it: fill in what is missing, and tell me what is not clear yet. Don't make the video yet.`) },
  ]);
};

/* The tab */

register('script', {
  async enter() {
    const wish = [remembered(`script:${project.path}`, null), 'script/script.md', texts()[0]?.path].find((path) => path && fileAt(path));
    if (open && fileAt(open.path)) await open.check();
    else if (wish) await openText(wish).catch(toast);
    render();
    renderPaper();
  },
  leave: () => open?.save(),
  key(event) {
    if (isTyping(event.target) || event.metaKey || event.key !== 'Enter' || !open || event.target.matches('button')) return false;
    area.focus();
    return true;
  },
  undo: (again) => document.execCommand(again ? 'redo' : 'undo'),
});

onFiles((changed) => {
  if (open && changed.includes(open.path) && fileAt(open.path)) void open.check();
  if (document.body.dataset.view === 'script') render();
});
