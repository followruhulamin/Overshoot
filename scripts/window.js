// Runs inside the real window of a debug build, in the project that scripts/smoke.mjs made. See
// doc/spec/testing.md. PROJECT is replaced by the path of that folder.

const report = (text) => window.__TAURI__.event.emit('report', text);
const wait = (time) => new Promise((done) => setTimeout(done, time));
const until = async (what, holds, limit = 40_000) => {
  for (const end = performance.now() + limit; performance.now() < end; await wait(50)) if (await holds()) return report(`ok: ${what}`);
  throw new Error(`${what}: not in time`);
};
const press = (key, more = {}) => {
  const isWindows = navigator.userAgent.includes('Windows');
  const how = { key, bubbles: true, cancelable: true, shiftKey: more.shift ?? false, ctrlKey: isWindows, metaKey: !isWindows };
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', how));
};

addEventListener('error', ({ message }) => report(`error: ${message}`));
addEventListener('unhandledrejection', ({ reason }) => report(`error: ${reason?.stack ?? reason}`));
addEventListener('load', async () => {
  try {
    await until('the window starts', () => document.body.dataset.view === 'home');
    const [{ openAnything }, editor, reviewer, { project }, { show }] = await Promise.all(['home', 'editor', 'reviewer', 'project', 'shell'].map((name) => import(new URL(`${name}.js`, location.href).href)));
    await openAnything('PROJECT');
    await until('the project opens', () => project.files.length > 3);
    await show('edit');
    await until('the composition is on the stage', () => editor.state.comp?.duration === 2 && document.querySelector('#paper iframe'));
    await editor.go(1);
    await wait(1500);
    const problems = async () => (await editor.page.call('about')).problems;
    await until('the page has no problems', async () => !(await problems()).length, 5000).catch(async () => {
      throw new Error(`Problems: ${await problems()}`);
    });

    // The layers are in the timeline, and one can be changed, taken back, and written to the file.
    const before = editor.state.doc.text;
    editor.selectAll();
    press('d');
    await until('duplicating makes a copy', () => editor.state.doc.text.length > before.length);
    if (navigator.userAgent.includes('Windows')) press('z');
    else editor.undo();
    await until('undo takes it back', () => editor.state.doc.text === before);

    // ProRes: Windows can only show a copy.
    const clip = project.files.find(({ path }) => path.startsWith('render/clip') && path.endsWith('.mov'));
    void reviewer.openVideo(`${project.path}/${clip.path}`);
    await until('a ProRes video opens in Review', () => document.body.dataset.video === 'open' && document.querySelector('#title').textContent.startsWith('clip'), 60_000);
    await until('the video has a picture', () => document.querySelector('#video').videoWidth === 640 && document.querySelector('#video').readyState >= 2);
    const film = project.files.find(({ path }) => path.startsWith('render/hevc'));
    void reviewer.openVideo(`${project.path}/${film.path}`);
    await until('an HEVC video opens in Review', () => document.body.dataset.video === 'open' && document.querySelector('#title').textContent.startsWith('hevc') && document.querySelector('#video').readyState >= 2, 60_000);
    report(`texts: ${document.querySelector('#open').title} | ${document.querySelector('#reveal').textContent}`);
    report('look: review');
    await wait(6000);
    await show('edit');
    report('look: edit');
    await wait(6000);
    report('done');
  } catch (error) {
    report(`failed: ${error}`);
  }
});
