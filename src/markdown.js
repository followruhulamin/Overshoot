// Turns the Markdown people write in scripts into HTML. Covers what a script needs: headings,
// lists, check boxes, tables, quotes, code, links and pictures. Everything else stays plain text.

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** @param image turns the path of a picture into an address the window can load, or into nothing.
    Then its description shows instead */
export function markdown(text, { image = (path) => path } = {}) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---(\n|$)/, '').split('\n');
  return blocks(lines, { image });
}

const RULE = /^ {0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^ {0,3}(```+|~~~+)(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function blocks(lines, options) {
  const out = [];
  let i = 0;
  const paragraph = [];
  const flush = () => {
    if (paragraph.length) out.push(`<p>${inline(paragraph.splice(0).join('\n'), options)}</p>`);
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    if (/^ {0,3}<!--/.test(line)) {
      flush();
      while (i < lines.length && !lines[i].includes('-->')) i++;
      i++;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2], options)}</h${level}>`);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      flush();
      const quoted = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) quoted.push(lines[i].replace(/^ {0,3}> ?/, ''));
      out.push(`<blockquote>${blocks(quoted, options)}</blockquote>`);
      continue;
    }
    if (line.includes('|') && DIVIDER.test(lines[i + 1] ?? '') && lines[i + 1].includes('-')) {
      flush();
      const rows = [cells(line)];
      const sides = cells(lines[i + 1]).map((cell) => (/^:.*:$/.test(cell) ? 'center' : cell.endsWith(':') ? 'right' : ''));
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      const row = (list, tag) => `<tr>${rows[0].map((_, n) => `<${tag}${sides[n] ? ` class="${sides[n]}"` : ''}>${inline(list[n] ?? '', options)}</${tag}>`).join('')}</tr>`;
      out.push(`<table><thead>${row(rows[0], 'th')}</thead><tbody>${rows.slice(1).map((list) => row(list, 'td')).join('')}</tbody></table>`);
      continue;
    }
    // A number only starts a list on a line of its own, so "In\n2026." stays a sentence.
    if (ITEM.test(line) && (!paragraph.length || !/^\s*\d/.test(line))) {
      flush();
      const taken = list(lines, i, options);
      out.push(taken.html);
      i = taken.next;
      continue;
    }
    paragraph.push(line.trim() + (/ {2,}$/.test(line) ? '  ' : ''));
    i++;
  }
  flush();
  return out.join('\n');
}

function list(lines, from, options) {
  const [, indent, bullet] = ITEM.exec(lines[from]);
  const ordered = /\d/.test(bullet);
  const items = [];
  let i = from;
  while (i < lines.length) {
    const item = ITEM.exec(lines[i]);
    if (!item || item[1].length !== indent.length || /\d/.test(item[2]) !== ordered) break;
    const inner = [item[3]];
    const depth = item[1].length + item[2].length + 1;
    for (i++; i < lines.length; i++) {
      const line = lines[i];
      const space = /^\s*/.exec(line)[0].length;
      if (!line.trim()) {
        // An empty line belongs to the list only when the list goes on after it.
        const next = lines.slice(i).find((one) => one.trim());
        if (next === undefined || /^\s*/.exec(next)[0].length <= indent.length) break;
        inner.push('');
      } else if (space > indent.length) inner.push(line.slice(Math.min(space, depth)));
      else break;
    }
    items.push(entry(inner, options));
    const next = lines.slice(i).findIndex((one) => one.trim());
    if (next > 0 && ITEM.exec(lines[i + next])?.[1].length === indent.length) i += next;
  }
  const tag = ordered ? 'ol' : 'ul';
  const start = ordered && parseInt(bullet, 10) !== 1 ? ` start="${parseInt(bullet, 10)}"` : '';
  return { html: `<${tag}${start}>${items.join('')}</${tag}>`, next: i };
}

function entry(lines, options) {
  const box = /^\[([ xX])\]\s+/.exec(lines[0]);
  if (box) lines[0] = lines[0].slice(box[0].length);
  const inner = blocks(lines, options).replace(/^<p>([\s\S]*?)<\/p>/, '$1');
  return box ? `<li class="task${box[1] === ' ' ? '' : ' done'}">${inner}</li>` : `<li>${inner}</li>`;
}

/** The cells of a row in a table. `\|` is a line in the text, and not the end of a cell. */
const cells = (line) => line.trim().replaceAll('\\|', '\u0001').replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim().replaceAll('\u0001', '|'));

/** Pieces that are finished are set aside, so later rules can't change what is inside them. */
function inline(text, { image }) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const safe = (address) => (/^(https?:|mailto:|#|[^:]*$)/i.test(address.trim()) ? address.trim() : '');
  return escape(text)
    .replace(/(`+)(.+?)\1(?!`)/g, (_, __, code) => keep(`<code>${code.trim()}</code>`))
    .replace(/\\([\\`*_{}[\]()#+\-.!|~&])/g, (_, letter) => keep(letter))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;.*?&quot;)?\)/g, (_, alt, path) => {
      const address = image(path.replaceAll('&amp;', '&'));
      return address ? keep(`<img src="${escape(address)}" alt="${alt}">`) : alt;
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;.*?&quot;)?\)/g, (_, label, address) => `${keep(`<a title="${safe(address)}">`)}${label}${keep('</a>')}`)
    .replace(/(\*\*|__)(\S|\S.*?\S)\1/gs, '<strong>$2</strong>')
    .replace(/(^|[^\w*])\*(\S|\S.*?\S)\*(?!\w)/gs, '$1<em>$2</em>')
    .replace(/(^|\W)_(\S|\S.*?\S)_(?!\w)/gs, '$1<em>$2</em>')
    .replace(/~~(\S|\S.*?\S)~~/gs, '<del>$1</del>')
    .replace(/ {2,}\n/g, '<br>\n')
    .replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n]);
}

const HEARD = /hear|voice|spoken|say|narrat|dialog|audio|\bvo\b/i;

/** What is in the columns for the voice, in all the tables of a script. */
function heard(text) {
  const lines = text.split('\n');
  const found = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].includes('|') || !lines[i + 1].includes('-') || !DIVIDER.test(lines[i + 1])) continue;
    const column = cells(lines[i]).findIndex((name) => HEARD.test(name));
    for (i += 2; i < lines.length && lines[i].includes('|'); i++) if (column >= 0) found.push(cells(lines[i])[column] ?? '');
  }
  return found.join('\n').trim();
}

const wordsIn = new Intl.Segmenter(undefined, { granularity: 'word' });

/** How long it takes to say this out loud, in seconds. When a table says what we hear, only that
    counts. Otherwise it is the plain text: no headings, facts like "**Size:** …", tasks or code. */
export function speakingTime(text, wordsPerMinute = 150) {
  const plain = () => text.replace(/```[\s\S]*?(```|$)|<!--[\s\S]*?(-->|$)/g, '').replace(/^\s*(#+ .*|\|.*|[-*+] \*\*[^*]+:\*\*.*|[-*+] \[[ xX]\].*)$/gm, '');
  let count = 0;
  for (const { isWordLike } of wordsIn.segment(heard(text) || plain())) if (isWordLike) count++;
  return { words: count, seconds: (count / wordsPerMinute) * 60 };
}
