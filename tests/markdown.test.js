import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdown, speakingTime } from '../src/markdown.js';

test('headings, text and emphasis', () => {
  assert.equal(markdown('# Launch *film*\n\nTwo\nlines  \nbreak **bold** and `a < b`'), '<h1>Launch <em>film</em></h1>\n<p>Two\nlines<br>\nbreak <strong>bold</strong> and <code>a &lt; b</code></p>');
  assert.equal(markdown('snake_case_name and 2 * 3 * 4'), '<p>snake_case_name and 2 * 3 * 4</p>');
  assert.equal(markdown('*a* *b*, _c_ (*d e*) __f__ ~~g h~~ **i *j* k**'), '<p><em>a</em> <em>b</em>, <em>c</em> (<em>d e</em>) <strong>f</strong> <del>g h</del> <strong>i <em>j</em> k</strong></p>');
  assert.equal(markdown('---\ntitle: x\n---\nText'), '<p>Text</p>');
});

test('lists inside lists, and check boxes', () => {
  assert.equal(markdown('- one\n  - two\n- three'), '<ul><li>one\n<ul><li>two</li></ul></li><li>three</li></ul>');
  assert.equal(markdown('- [ ] open\n- [x] done'), '<ul><li class="task">open</li><li class="task done">done</li></ul>');
  assert.equal(markdown('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
  assert.equal(markdown('It was in\n2026. A good year.'), '<p>It was in\n2026. A good year.</p>');
  assert.equal(markdown('Before:\n- a\n\nAfter'), '<p>Before:</p>\n<ul><li>a</li></ul>\n<p>After</p>');
});

test('tables', () => {
  assert.equal(markdown('| Time | Shot |\n|---|:-:|\n| 0:00 | Logo \\| intro |'), '<table><thead><tr><th>Time</th><th class="center">Shot</th></tr></thead><tbody><tr><td>0:00</td><td class="center">Logo | intro</td></tr></tbody></table>');
  assert.equal(markdown('a | b\nno table'), '<p>a | b\nno table</p>');
});

test('quotes, code and pictures', () => {
  assert.equal(markdown('> said\n> twice'), '<blockquote><p>said\ntwice</p></blockquote>');
  assert.equal(markdown('```js\n<b>*x*</b>\n```'), '<pre><code>&lt;b&gt;*x*&lt;/b&gt;</code></pre>');
  assert.equal(markdown('![Logo](a.png)', { image: (path) => `p:/${path}` }), '<p><img src="p:/a.png" alt="Logo"></p>');
  assert.equal(markdown('See ![the logo](https://x.y/a.png) here', { image: () => '' }), '<p>See the logo here</p>');
});

test('nothing in a script can become a tag of its own', () => {
  assert.equal(markdown('<script>x</script>'), '<p>&lt;script&gt;x&lt;/script&gt;</p>');
  assert.ok(!markdown('[x](javascript:alert(1)) [y](javascript:void)').includes('javascript'));
  assert.ok(!markdown('![a" onerror="x](b.png)').includes('" onerror'));
});

test('never hangs on odd input', () => {
  for (const odd of ['', '\n\n', '```', '- ', '-', '1.', '|', '|\n|-|', '> ', '***', '**', '`', '- a\n\n\n- b', '  - x\n- y', '<!-- open']) assert.equal(typeof markdown(odd), 'string', odd);
});

test('counts spoken words only', () => {
  const { words, seconds } = speakingTime('# Title is not spoken\n\nOne two three.\n\n```\ncode here\n```\nIt’s five');
  assert.equal(words, 5);
  assert.equal(seconds, 2);
  assert.equal(speakingTime('আমার সোনার বাংলা').words, 3);
  assert.equal(speakingTime('- **Size:** 1080 × 1920\n- [ ] ask Ana\n<!-- two\nlines -->\n\nHello there').words, 2);
});

test('a table with a column for the voice is the script', () => {
  const table = '| Time | What we hear | What we see |\n| --- | --- | --- |\n| 0:00 | Good morning, Dhaka. | A long red street |\n| 0:04 | Hello! |  |';
  assert.equal(speakingTime(`Some words around it.\n\n${table}\n\nAnd more.`).words, 4);
  assert.equal(speakingTime('| Time | What we hear |\n| --- | --- |\n| 0:00 |  |\n\nNot in the table').words, 4);
});
