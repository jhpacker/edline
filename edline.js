#!/usr/bin/env node
// edline: edit the text of a hand-written HTML site in your browser, and save only what
// changed back into its files. MIT license, (c) 2026 Quantable LLC, the makers of Telltale
// Bot (https://telltale.bot). No dependencies.
//
//   edline [dir] [--port 8769] [--bold b|strong] [--italic i|em] [--scripts]
//
// Serves dir (default: the current folder) on http://localhost:8769/ with every block of
// text editable in place: click a paragraph, heading, list item, table cell, button or
// nav and type. Enter, Cmd-S or clicking away saves; Esc puts the text back. A save
// rewrites only what changed, in that one block of the source file, so the rest of the
// file stays byte for byte as it was and `git diff` shows your edit and nothing else.
// Shift-Enter breaks the line (a <br>; in a code block, Enter is a newline). Cmd-Z and
// Cmd-Shift-Z undo and redo within the block being edited. Cmd-click follows a link; the
// bar's Editing switch turns editing off to browse normally. (Ctrl for Cmd outside macOS.)
//
// Deleting a block: the bar's Delete, while the block is being edited (any typing in it
// is dropped). It goes from the file as a whole element: its lines when it sits alone on
// them, else the element only. A table cell takes its row, and what the deletion leaves
// empty goes too: a list, a table or a part of one, a list item that held only the
// block, a quote, a figure, never a section, article, main, header, footer, nav or the
// body. When more than the block goes (the rest of a table row, say), it asks first and
// says what. The bar's Undo (or Cmd-Z with no block being edited) puts the last deletion
// back, as long as the text around it is still in the file and edline has not been
// restarted; otherwise git has it. The page reloads after either, so the blocks' numbers
// match the file again.
//
// Formatting, from the bar's buttons or the keys: bold (Cmd-B), italic (Cmd-I), code
// (Cmd-E), a link (Cmd-K: with the caret in a link, change its address, or empty it to
// remove the link) and the bar's Clear, which takes bold, italic and code off. On a
// selection it applies to the selection, or takes it off when all of it already has it;
// with only a caret, to the word around it. Bold and italic write the tags the site's
// pages use more (bare <b> or <strong>, <i> or <em>; strong and em when neither is used),
// or what --bold and --italic say. Typing stays plain text: pasting drops formatting, and
// no new paragraphs, list items or images (do those in the HTML), nor <title> or the meta
// description. A header or footer copied into every page is edited one page at a time.
// PHP pages are not served (nothing here runs PHP). The pages' own scripts do not run
// while editing (a content security policy allows only the editor's), so analytics see
// nothing and no script rewrites the text being edited; --scripts lets them run, for text
// a script must show first.
//
// How a save finds its place: each editable block (an element whose content is text and
// inline elements only; the outermost such) is numbered in the served page. The browser
// sends the block's HTML from before and after the edit; the server re-parses the file,
// finds that block (by number, checked against its text; by its text when the file has
// changed since), and diffs the browser's before and after token by token (entities
// decoded; a longest common subsequence). Every token the edit kept stays as the source
// writes it, and only what changed is written, as the browser writes it: bolding a
// sentence with a link in it adds <b> and </b> and leaves the link's own tag alone, while
// a link whose address changed gets the browser's quoting (an attribute that something
// else in the page changed, such as an empty style="", is not written). When the two do
// not line up, nothing is written and the page says so. A deletion finds its block the
// same way, keeps what it removed with the 80 characters on each side (in memory), and is
// refused when it would change any other block (text after an element whose end tag is
// left out would join the block before it). Listens on 127.0.0.1 only; saves, deletions
// and undos need a same-origin request to a localhost Host, and only files under dir are
// served or written (no dotfiles).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = '0.1.0';
const USAGE = `edline ${VERSION}: edit a static HTML site's text in your browser

  edline [dir] [options]

  dir               the site's folder (default: the current folder)
  --port <n>        port on 127.0.0.1 (default 8769)
  --bold b|strong   the tag bold writes (default: what the pages use more)
  --italic i|em     the tag italic writes (default: what the pages use more)
  --scripts         let the pages' own scripts run while editing
  -h, --help        this text
  -v, --version     the version`;

// The command line: flags, and the folder as the one other argument (or --root).
const FLAGS = { port: 1, root: 1, bold: 1, italic: 1, scripts: 0, help: 0, h: 0, version: 0, v: 0 };
function options(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--?([a-z]+)$/.exec(argv[i]);
    if (!m) { o._.push(argv[i]); continue; }
    if (!(m[1] in FLAGS)) o.bad = argv[i];
    else if (FLAGS[m[1]]) o[m[1]] = argv[++i] === undefined ? '' : argv[i];
    else o[m[1]] = true;
  }
  return o;
}
const OPT = options(process.argv.slice(2));
const PORT = Number(OPT.port || 8769);
const ROOT = path.resolve(OPT.root || OPT._[0] || '.');
const BOLD = OPT.bold || '';
const ITALIC = OPT.italic || '';
const SCRIPTS = !!OPT.scripts;

// --- HTML structure -------------------------------------------------------------------

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const RAW = new Set(['script', 'style', 'textarea', 'title']);
// Kept whole and never entered: their markup is not text.
const ATOM = new Set(['svg', 'math', 'picture']);
// What an editable block may contain besides text and atoms.
const INLINE = new Set('a abbr b bdi bdo br cite code data del dfn em i img ins kbd mark q s samp small span strong sub sup time u var wbr'.split(' '));
// Never looked into for editable blocks.
const SKIP = new Set('head script style template textarea title noscript select iframe video audio canvas object'.split(' '));
const NOUNIT = new Set(['html', 'body']);
// The end tags hand-written HTML leaves out: a start tag here closes an open <p> ...
const CLOSES_P = new Set('address article aside blockquote details div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul'.split(' '));
// ... and these close an open sibling, looking no further up than the container.
const IMPLIED = {
  li: [new Set(['li']), new Set(['ul', 'ol', 'menu'])],
  dt: [new Set(['dt', 'dd']), new Set(['dl'])],
  dd: [new Set(['dt', 'dd']), new Set(['dl'])],
  tr: [new Set(['tr']), new Set(['table', 'thead', 'tbody', 'tfoot'])],
  td: [new Set(['td', 'th']), new Set(['tr', 'table'])],
  th: [new Set(['td', 'th']), new Set(['tr', 'table'])],
};

// Index of the '>' ending a tag whose attributes start at j (quotes respected), or -1.
function tagEnd(s, j) {
  let q = null;
  for (; j < s.length; j++) {
    const c = s[j];
    if (q) { if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '>') return j;
  }
  return -1;
}

// A light HTML tree: per element its name, children, offsets in src (start of the start
// tag, open = after it, close = start of the end tag, end = after it; ins = where an
// attribute can go) and whether it has text of its own.
function parse(src) {
  const n = src.length;
  const root = { name: '#root', parent: null, children: [], text: false, open: 0, close: n };
  let cur = root;
  function shut(node, at, end) {
    for (let x = cur; x !== node; x = x.parent) x.close = x.end = at;
    node.close = at;
    node.end = end;
    cur = node.parent;
  }
  const nameRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/y;
  let i = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const stop = lt < 0 ? n : lt;
    if (stop > i && /\S/.test(src.slice(i, stop))) cur.text = true;
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src[lt + 1] === '!' || src[lt + 1] === '?') {
      const e = src.indexOf('>', lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    nameRe.lastIndex = lt;
    const m = nameRe.exec(src);
    if (!m) { cur.text = true; i = lt + 1; continue; } // a bare '<' is text
    const gt = tagEnd(src, nameRe.lastIndex);
    if (gt < 0) break;
    const name = m[2].toLowerCase();
    i = gt + 1;
    if (m[1]) {
      for (let x = cur; x !== root; x = x.parent) {
        if (x.name === name) { shut(x, lt, gt + 1); break; }
      }
      continue;
    }
    const rule = IMPLIED[name];
    if (rule) {
      for (let x = cur; x !== root && !rule[1].has(x.name); x = x.parent) {
        if (rule[0].has(x.name)) { shut(x, lt, lt); break; }
      }
    }
    if (CLOSES_P.has(name) && cur.name === 'p') shut(cur, lt, lt);
    const selfClosing = src[gt - 1] === '/';
    const node = {
      name, parent: cur, children: [], text: false,
      start: lt, open: gt + 1, ins: selfClosing ? gt - 1 : gt, close: -1, end: -1,
    };
    cur.children.push(node);
    if (VOID.has(name) || selfClosing) { node.close = node.end = gt + 1; continue; }
    if (RAW.has(name)) {
      const re = new RegExp('</' + name + '\\b', 'ig');
      re.lastIndex = i;
      const r = re.exec(src);
      node.close = r ? r.index : n;
      const e = r ? src.indexOf('>', r.index) : -1;
      node.end = e < 0 ? n : e + 1;
      i = node.end;
      continue;
    }
    cur = node;
  }
  while (cur !== root) shut(cur, n, n);
  return root;
}

function leafy(node) {
  return node.children.every(c => ATOM.has(c.name) || (INLINE.has(c.name) && leafy(c)));
}
function hasText(node) {
  return node.text || node.children.some(c => !ATOM.has(c.name) && hasText(c));
}

// The editable blocks, in document order: elements with text whose content is text,
// inline elements and atoms only, and that sit in no other such element.
function units(root) {
  const out = [];
  (function walk(node) {
    for (const c of node.children) {
      if (SKIP.has(c.name) || ATOM.has(c.name)) continue;
      if (!NOUNIT.has(c.name) && leafy(c) && hasText(c)) out.push(c);
      else walk(c);
    }
  })(root);
  return out;
}

// --- Matching browser HTML to the source ----------------------------------------------

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '­',
  ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”',
  bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  prime: '′', Prime: '″', copy: '©', reg: '®', trade: '™',
  deg: '°', plusmn: '±', times: '×', divide: '÷', minus: '−',
  le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞',
  frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
  micro: 'µ', para: '¶', sect: '§', dagger: '†', Dagger: '‡',
  larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔',
  lArr: '⇐', rArr: '⇒', hArr: '⇔', check: '✓', cross: '✗',
  euro: '€', pound: '£', yen: '¥', cent: '¢', curren: '¤',
  ensp: ' ', emsp: ' ', thinsp: ' ', hairsp: ' ', zwnj: '‌',
  zwj: '‍', lrm: '‎', rlm: '‏', NonBreakingSpace: ' ',
  iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', not: '¬',
  acute: '´', uml: '¨', cedil: '¸', macr: '¯', brvbar: '¦',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä',
  Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É',
  Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î',
  Iuml: 'Ï', Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô',
  Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', Ugrave: 'Ù', Uacute: 'Ú',
  Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', szlig: 'ß', agrave: 'à',
  aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
  aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê',
  euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
  ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ',
  ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û',
  uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
};

function decode(ref) {
  if (ref[0] === '#') {
    const cp = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : null;
  }
  return Object.prototype.hasOwnProperty.call(ENTITIES, ref) ? ENTITIES[ref] : null;
}

// Offset just past the end tag matching an atom's start tag (nesting counted).
function atomEnd(s, name, from) {
  const re = new RegExp('<(/?)' + name + '\\b[^>]*>', 'gi');
  re.lastIndex = from;
  let depth = 1;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) { if (--depth === 0) return re.lastIndex; }
    else if (!m[0].endsWith('/>')) depth++;
  }
  return s.length;
}

// Tokens of an HTML fragment, each {s: offset, k: what it means}: a character (an
// entity decoded), a tag by name only ('<b>', '</b>'), an atom whole ('<svg>'), or a
// comment as written. Two serializations of one DOM give the same k sequence. With full,
// a tag's key has its href too, and an atom's is the atom as written: for comparing two
// of the browser's own serializations, where a link's new address is a change but no
// other attribute is (the editor changes no other, and what something else in the page
// sets, such as the empty style="" left behind when a style is set and taken off again,
// is not the person's edit).
function tokens(s, full) {
  const out = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === '<') {
      if (s.startsWith('<!--', i)) {
        const e = s.indexOf('-->', i + 4);
        const j = e < 0 ? n : e + 3;
        out.push({ s: i, k: s.slice(i, j) });
        i = j;
        continue;
      }
      const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(s.slice(i, i + 64));
      const gt = m ? tagEnd(s, i + m[0].length) : -1;
      if (gt >= 0) {
        const name = m[2].toLowerCase();
        const j = !m[1] && ATOM.has(name) && s[gt - 1] !== '/' ? atomEnd(s, name, gt + 1) : gt + 1;
        let k = '<' + m[1] + name + '>';
        if (full && j !== gt + 1) k = s.slice(i, j);
        else if (full && !m[1]) k = '<' + name + hrefOf(s.slice(i, j)) + '>';
        out.push({ s: i, k });
        i = j;
        continue;
      }
    } else if (c === '&') {
      const m = /^&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{0,31});/.exec(s.slice(i, i + 40));
      const d = m && decode(m[1]);
      if (d) { out.push({ s: i, k: d }); i += m[0].length; continue; }
    } else if (c === '\r' && s[i + 1] === '\n') {
      out.push({ s: i, k: '\n' });
      i += 2;
      continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i));
    out.push({ s: i, k: ch });
    i += ch.length;
  }
  return out;
}

// A tag's href, as ' href="..."' (or '' without one).
function hrefOf(tag) {
  const m = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(tag);
  return m ? ' href="' + (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]) + '"' : '';
}

function sameKeys(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].k !== b[i].k) return false;
  return true;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Breaks at the very end (closing tags and whitespace may follow): they draw nothing.
const BR_END = /<br\s*\/?>(?:\s*<br\s*\/?>)*((?:\s|<\/[a-zA-Z][a-zA-Z0-9]*>)*)$/i;
const NL_END = /\n((?:<\/[a-zA-Z][a-zA-Z0-9]*>)*)$/;

// The edits that turn token list B into A, in order: hunks {b0, b1, a0, a1}, B's tokens
// [b0, b1) replaced by A's [a0, a1). The tokens kept are a longest common subsequence,
// so wrapping text in a tag is two insertions, not the text replaced. Past ~4M cells the
// middle that differs is one hunk.
function diff(B, A) {
  let p = 0;
  while (p < B.length && p < A.length && B[p].k === A[p].k) p++;
  let q = 0;
  while (q < B.length - p && q < A.length - p && B[B.length - 1 - q].k === A[A.length - 1 - q].k) q++;
  const n = B.length - p - q;
  const m = A.length - p - q;
  if (!n && !m) return [];
  if (!n || !m || n * m > 4e6) return [{ b0: p, b1: p + n, a0: p, a1: p + m }];
  const W = m + 1;
  const L = new Uint32Array((n + 1) * W); // L[i*W+j]: LCS of B[p+i..] and A[p+j..]
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * W + j] = B[p + i].k === A[p + j].k ? L[(i + 1) * W + j + 1] + 1
        : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  let hi = -1;
  let hj = -1;
  while (i < n || j < m) {
    if (i < n && j < m && B[p + i].k === A[p + j].k) { // equal tokens always lie on an LCS
      if (hi >= 0) out.push({ b0: p + hi, b1: p + i, a0: p + hj, a1: p + j });
      hi = -1;
      i++;
      j++;
      continue;
    }
    if (hi < 0) { hi = i; hj = j; }
    if (j < m && (i === n || L[i * W + j + 1] >= L[(i + 1) * W + j])) j++;
    else i++;
  }
  if (hi >= 0) out.push({ b0: p + hi, b1: p + n, a0: p + hj, a1: p + m });
  return out;
}

// The block a request names among list, the file's blocks: number id, checked against
// before (its innerHTML in the browser when it took focus), or when the file has changed
// since the page loaded, the block with that text nearest id. Else a 409 ending with
// instead (what to do in the HTML).
function find(src, list, id, before, instead) {
  const B0 = tokens(before);
  const fits = u => sameKeys(tokens(src.slice(u.open, u.close)), B0);
  if (list[id] && fits(list[id])) return list[id];
  let best = -1;
  list.forEach((x, j) => {
    if (fits(x) && (best < 0 || Math.abs(j - id) < Math.abs(best - id))) best = j;
  });
  if (best >= 0) return list[best];
  throw new HttpError(409, 'this text does not match the file any more. Reload the page ' +
    '(the file may have changed); if it keeps happening, ' + instead + ' in the HTML.');
}

// Applies one block's edit to file: the browser's innerHTML before and after. Returns
// {changed, inner (the block's new source HTML), edits: [[old, new], ...]}.
function save(file, id, before, after) {
  const src = fs.readFileSync(file, 'utf8');
  const u = find(src, units(parse(src)), id, before, 'edit this part');
  // Browsers add a <br> when a block is emptied or ends in a space, and the editor's line
  // break at the very end leaves one break too many.
  if (BR_END.test(after) && !BR_END.test(before)) after = after.replace(BR_END, '$1');
  if (NL_END.test(after) && !NL_END.test(before)) after = after.replace(NL_END, '$1');
  const inner = src.slice(u.open, u.close);
  const S = tokens(inner); // token for token the same as before's (fits)
  const B = tokens(before, true);
  const A = tokens(after, true);
  const at = (T, len, idx) => (idx < T.length ? T[idx].s : len);
  let out = inner;
  const edits = [];
  const hunks = diff(B, A);
  for (let h = hunks.length - 1; h >= 0; h--) { // from the end, so offsets hold
    const { b0, b1, a0, a1 } = hunks[h];
    const from = at(S, inner.length, b0);
    const to = at(S, inner.length, b1);
    let repl = after.slice(at(A, after.length, a0), at(A, after.length, a1));
    // Editing turns typed spaces at the ends of words into no-break spaces; keep them only
    // where the changed span already had one.
    const was = before.slice(at(B, before.length, b0), at(B, before.length, b1));
    if (!/&nbsp;|\u00a0/.test(was)) repl = repl.replace(/&nbsp;|\u00a0/g, ' ');
    // Nor an empty style="" the span did not have (see tokens).
    if (!/\sstyle=""/.test(was)) repl = repl.replace(/(<[a-zA-Z][^>]*?)\s+style=""/g, '$1');
    const old = out.slice(from, to);
    if (old === repl) continue;
    out = out.slice(0, from) + repl + out.slice(to);
    edits.unshift([old, repl]);
  }
  if (!edits.length) return { changed: false, inner };
  fs.writeFileSync(file, src.slice(0, u.open) + out + src.slice(u.close));
  return { changed: true, inner: out, edits };
}

// --- Deleting a block -------------------------------------------------------------------

// What goes with a deleted block when it leaves it empty: a list, a table or a part of
// one, a list item or table cell that held only the block, a quote, a figure. A table
// cell always takes its row. Nothing else, so never a section, article, main, header,
// footer, nav or the body.
const EMPTIED = Object.assign(Object.create(null), {
  ul: 'list', ol: 'list', menu: 'list', dl: 'list', li: 'list item', table: 'table',
  thead: 'table head', tbody: 'table body', tfoot: 'table foot', tr: 'table row',
  td: 'table cell', th: 'table cell', blockquote: 'quote', figure: 'figure',
});
// Content that is not a block of text; when any goes with a block, the delete asks first.
const MEDIA = new Set(('img svg math picture video audio iframe object embed canvas input ' +
  'select textarea button hr form script style template').split(' '));
// Characters kept on each side of a deleted block, to find its place again.
const CONTEXT = 80;

// An element's text, spaces collapsed, cut to n characters, in quotes.
function quoted(html, n) {
  const t = tokens(html).map(x => x.k).filter(k => k.length < 2 || k[0] !== '<').join('')
    .replace(/\s+/g, ' ').trim();
  return '“' + (t.length > n ? t.slice(0, n - 1) + '…' : t) + '”';
}

// The end of x's own source: where its end tag is left out (an <li> closed by the next
// <li>), before the whitespace that leads to the tag that closed it.
function ownEnd(src, x) {
  let e = x.end;
  if (x.close === e) while (e > x.open && /\s/.test(src[e - 1])) e--;
  return e;
}

// Deletes block id (before: its innerHTML in the browser when it took focus) from file,
// with what it leaves empty (EMPTIED): whole lines when that sits alone on its lines,
// else the element only. When other text or content would go too, nothing is written
// unless sure is the key of this very deletion: it returns {ask (the question, saying
// what goes), sure (the key)}. Otherwise {gone (what went, in words), undo: {at, text,
// pre, post}}: the text removed, where, and the text on each side of it.
function remove(file, id, before, sure) {
  const src = fs.readFileSync(file, 'utf8');
  const list = units(parse(src));
  const u = find(src, list, id, before, 'delete it');
  let t = u;
  for (;;) {
    const p = t.parent;
    if ((t.name === 'td' || t.name === 'th') && p.name === 'tr') t = p;
    else if (EMPTIED[p.name] && !p.text && p.children.length === 1) t = p;
    else break;
  }
  let a = t.start;
  let b = ownEnd(src, t);
  const ls = src.lastIndexOf('\n', a - 1) + 1;
  const le = src.indexOf('\n', b);
  if (!/\S/.test(src.slice(ls, a)) && !/\S/.test(src.slice(b, le < 0 ? src.length : le))) {
    a = ls;
    b = le < 0 ? src.length : le + 1;
  }
  const out = src.slice(0, a) + src.slice(b);
  // Every other block must stay as it was: with an end tag left out, text after the
  // deleted element could join the block before it.
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const kept = list.filter(x => x.start < a || x.start >= b).map(x => norm(src.slice(x.open, x.close)));
  const now = units(parse(out)).map(x => norm(out.slice(x.open, x.close)));
  if (kept.length !== now.length || kept.some((s, i) => s !== now[i])) {
    throw new HttpError(409, 'deleting this would change the text around it, so nothing was ' +
      'deleted: delete it in the HTML.');
  }
  const others = list.filter(x => x !== u && x.start >= a && x.start < b);
  let more = t !== u && t.text;
  const holds = c => { for (let x = u.parent; x; x = x.parent) if (x === c) return true; return false; };
  if (t !== u) {
    (function walk(x) {
      for (const c of x.children) {
        if (c === u || others.includes(c)) continue;
        if (MEDIA.has(c.name) || (c.text && !holds(c))) more = true;
        walk(c);
      }
    })(t);
  }
  const text = src.slice(a, b);
  const own = quoted(src.slice(u.open, u.close), 40);
  if (others.length || more) {
    const key = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    if (sure !== key) {
      const items = [own].concat(others.slice(0, 3).map(x => quoted(src.slice(x.open, x.close), 40)));
      if (others.length > 3) items.push((others.length - 3) + ' more');
      if (more) items.push('more that is not text');
      const last = items.pop();
      return {
        ask: 'Delete the ' + EMPTIED[t.name] + ': ' +
          (items.length ? items.join(', ') + ' and ' : '') + last + '?',
        sure: key,
      };
    }
  }
  fs.writeFileSync(file, out);
  return {
    gone: t === u ? own : 'the ' + EMPTIED[t.name] + ' with ' + own,
    undo: { at: a, text, pre: src.slice(Math.max(0, a - CONTEXT), a), post: src.slice(b, b + CONTEXT) },
  };
}

// Puts a deleted block back (rec: remove's undo) where the text that was on each side of
// it still meets: the CONTEXT characters on each side (where they meet more than once,
// the place nearest where it was), else the 24 on each side, met once. Else a 409.
function restore(file, rec) {
  const src = fs.readFileSync(file, 'utf8');
  for (const n of [CONTEXT, 24]) {
    const pre = rec.pre.slice(-n);
    const joint = pre + rec.post.slice(0, n);
    const hits = [];
    if (!joint) hits.push(Math.min(rec.at, src.length));
    for (let i = joint ? src.indexOf(joint) : -1; i >= 0; i = src.indexOf(joint, i + 1)) {
      hits.push(i + pre.length);
    }
    if (!hits.length || (n < CONTEXT && hits.length > 1)) continue;
    const at = hits.reduce((x, y) => (Math.abs(y - rec.at) < Math.abs(x - rec.at) ? y : x));
    fs.writeFileSync(file, src.slice(0, at) + rec.text + src.slice(at));
    return at;
  }
  throw new HttpError(409, 'the text around it has changed since. Restore it from git ' +
    '(git diff shows it).');
}

// --- The page --------------------------------------------------------------------------

function escAttr(s) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

// The page as served: each editable block numbered, and the editor's script (with the
// nonce the page's content security policy allows).
function instrument(src, file, nonce) {
  let out = '';
  let last = 0;
  units(parse(src)).forEach((u, i) => {
    out += src.slice(last, u.ins) + ' data-edline="' + i + '"';
    last = u.ins;
  });
  out += src.slice(last);
  const tag = '<script src="/__edline/edit.js" data-file="' + escAttr(file) + '"' +
    (nonce ? ' nonce="' + nonce + '"' : '') + ' defer></script>\n';
  const k = out.toLowerCase().lastIndexOf('</body');
  return k < 0 ? out + tag : out.slice(0, k) + tag + out.slice(k);
}

const PAGE = /\.html?$/i;
const PAGES_MAX = 2000;

// The site's pages, for the bar's list: .html and .htm files under the folder (not in
// dotted folders or node_modules), the home page first, then by depth and name.
function pages() {
  const out = [];
  (function walk(dir, rel) {
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const d of names) {
      if (out.length >= PAGES_MAX || d.name.startsWith('.') || d.name === 'node_modules') continue;
      if (d.isDirectory()) walk(path.join(dir, d.name), rel + d.name + '/');
      else if (d.isFile() && PAGE.test(d.name)) out.push('/' + rel + d.name);
    }
  })(ROOT, '');
  const home = p => (/^\/index\.html?$/i.test(p) ? 0 : 1);
  const depth = p => p.split('/').length;
  return out.sort((a, b) => home(a) - home(b) || depth(a) - depth(b) || a.localeCompare(b));
}

// The editor, run in the page. Serialized with toString: it sees only its argument.
function client(cfg) {
  'use strict';
  var file = document.currentScript.getAttribute('data-file');
  var blocks = Array.prototype.slice.call(document.querySelectorAll('[data-edline]'));
  var before = new WeakMap(); // block -> its innerHTML when it took focus
  var queue = Promise.resolve();
  var pending = 0;
  var KEY = 'edline.on';
  var on = true;
  try { on = localStorage.getItem(KEY) !== '0'; } catch (e) { /* default on */ }
  var plain = (function () {
    var d = document.createElement('div');
    try { d.contentEditable = 'plaintext-only'; } catch (e) { return false; }
    return d.contentEditable === 'plaintext-only';
  })();
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  var MOD = MAC ? '⌘' : 'Ctrl+';
  var HINT = 'Click text to edit · Enter or click away saves · Shift-Enter breaks the line · ' +
    MOD + 'Z undoes · Esc cancels · ' + (MAC ? '⌘-click' : 'Ctrl+click') + ' follows a link';
  // What each command finds (to toggle or clear) and the tag it writes.
  var SETS = {
    bold: ['b', 'strong'], italic: ['i', 'em'], code: ['code'],
    clear: ['b', 'strong', 'i', 'em', 'code', 'u', 's', 'mark']
  };
  var MAKE = { bold: cfg.bold, italic: cfg.italic, code: 'code' };
  // The keys, with the platform's own modifier (on a Mac, Ctrl-E and Ctrl-K stay text keys).
  var KEYS = { b: 'bold', i: 'italic', e: 'code', k: 'link', u: 'none',
    z: 'undo', Sz: 'redo', y: 'redo' };
  // Deletes that can be undone, newest last ({file, token, gone}), and a message for the
  // page after the reload: kept for the tab, across reloads.
  var UNDO = 'edline.undo';
  var FLASH = 'edline.flash';
  // Elements that count as one character of a block's text.
  var LEAF = { br: 1, img: 1, svg: 1, math: 1, picture: 1 };
  var WORD = /[\p{L}\p{N}\p{M}_'’-]/u;
  var hist = null; // the block being edited: {el, undo, redo, kind, t}
  var hold = null; // a block whose focus the link prompt took: its blur is not a save

  var css = document.createElement('style');
  css.textContent =
    'html.edline-on [data-edline]{cursor:text}' +
    'html.edline-on [data-edline]:hover{outline:1px dashed #0b8a6f;outline-offset:3px}' +
    'html.edline-on [data-edline]:focus{outline:2px solid #0b8a6f !important;outline-offset:3px}' +
    '[data-edline].edline-ok{outline:2px solid #2e9d4a !important;outline-offset:3px}' +
    '[data-edline].edline-bad{outline:2px solid #c0392b !important;outline-offset:3px}' +
    'body::after{content:"";display:block;height:64px}'; // room for the bar under the footer
  document.head.appendChild(css);

  function tool(cmd, face, name, key, toggle) {
    return '<button type="button" tabindex="-1" disabled data-cmd="' + cmd + '" title="' + name +
      (key ? ' (' + MOD + key + ')' : '') + '" aria-label="' + name + '"' +
      (toggle ? ' aria-pressed="false"' : '') +
      '>' + face + '</button>';
  }
  var UNDO_TITLE = 'Put back the last block deleted on this page (' + MOD + 'Z with no text being edited)';
  var host = document.createElement('div');
  var sh = host.attachShadow({ mode: 'open' });
  sh.innerHTML =
    '<style>' +
    '.bar{position:fixed;left:12px;bottom:12px;z-index:2147483647;display:flex;flex-wrap:wrap;' +
    'align-items:center;gap:6px 14px;max-width:calc(100vw - 24px);box-sizing:border-box;' +
    'padding:8px 12px;background:#14201d;color:#e8f2ef;border:1px solid #3b5550;' +
    'font:13px/1.35 -apple-system,system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.3)}' +
    'b{font-weight:700;letter-spacing:.02em}select{font:inherit;max-width:12em}' +
    'label{display:flex;align-items:center;gap:4px;cursor:pointer}' +
    '.tools{display:flex;gap:4px}' +
    'button{font:inherit;min-width:28px;height:26px;padding:0 7px;color:#e8f2ef;' +
    'background:#22332f;border:1px solid #3b5550;border-radius:3px;cursor:pointer}' +
    'button:hover:not(:disabled){background:#2d4540}' +
    'button[aria-pressed=true]{background:#0b8a6f;border-color:#0b8a6f;color:#fff}' +
    'button:disabled{opacity:.4;cursor:default}' +
    'button[data-cmd=delete]:hover:not(:disabled){background:#7a2e26;border-color:#a8473b}' +
    'button b{letter-spacing:0}button i{font-family:Georgia,serif}' +
    'button code{font:12px ui-monospace,Menlo,monospace}' +
    '.msg{color:#b9cbc6}.msg.ok{color:#7ee2a0}.msg.note{color:#ffd479}' +
    '.msg.bad{color:#ff9b8f;font-weight:600}' +
    '</style><div class="bar"><b>Edit mode</b><select aria-label="Page"></select>' +
    '<label><input type="checkbox"> Editing</label>' +
    '<span class="tools" role="toolbar" aria-label="Formatting">' +
    tool('bold', '<b>B</b>', 'Bold', 'B', true) + tool('italic', '<i>I</i>', 'Italic', 'I', true) +
    tool('code', '<code>&lt;/&gt;</code>', 'Code', 'E', true) +
    tool('link', 'Link', 'Link', 'K', true) +
    tool('clear', 'Clear', 'Clear bold, italic and code', '', false) +
    '</span><span class="tools" role="toolbar" aria-label="Blocks">' +
    tool('delete', 'Delete', 'Delete this block', '', false) +
    '<button type="button" tabindex="-1" disabled data-undo title="' + UNDO_TITLE +
    '" aria-label="Undo delete">Undo</button>' +
    '</span><span class="msg" role="status"></span></div>';
  document.body.appendChild(host);
  var sel = sh.querySelector('select');
  var box = sh.querySelector('input');
  var msg = sh.querySelector('.msg');
  var buttons = Array.prototype.slice.call(sh.querySelectorAll('button[data-cmd]'));
  var undoButton = sh.querySelector('button[data-undo]');
  cfg.pages.forEach(function (p) {
    var o = document.createElement('option');
    o.value = o.textContent = p;
    if (p === file) o.selected = true;
    sel.appendChild(o);
  });
  sel.addEventListener('change', function () {
    var to = sel.value;
    if (document.activeElement) document.activeElement.blur();
    queue.then(function () { location.href = to; });
  });
  box.addEventListener('change', function () { setOn(box.checked); });
  buttons.forEach(function (bt) {
    // Pressing a button must not take the focus (and the selection) from the text.
    bt.addEventListener('mousedown', function (e) { e.preventDefault(); });
    bt.addEventListener('click', function () { run(bt.getAttribute('data-cmd')); });
  });
  undoButton.addEventListener('mousedown', function (e) { e.preventDefault(); });
  undoButton.addEventListener('click', function () { undoDelete(); });

  var timer = 0;
  function say(text, kind, ms) {
    clearTimeout(timer);
    msg.textContent = text;
    msg.className = 'msg' + (kind ? ' ' + kind : '');
    if (kind === 'ok' || kind === 'note') {
      timer = setTimeout(function () { say(on ? HINT : 'Editing is off'); }, ms || 4000);
    }
  }

  function setOn(v) {
    if (!v && block(document.activeElement)) document.activeElement.blur();
    on = v;
    box.checked = v;
    try { localStorage.setItem(KEY, v ? '1' : '0'); } catch (e) { /* not remembered */ }
    document.documentElement.classList.toggle('edline-on', v);
    blocks.forEach(function (el) {
      if (v) el.contentEditable = plain ? 'plaintext-only' : 'true';
      else el.removeAttribute('contenteditable');
    });
    say(v ? HINT : 'Editing is off');
    sync();
  }

  function block(t) {
    return t && t.closest ? t.closest('[data-edline]') : null;
  }
  // The block being edited, if any.
  function editing() {
    var el = block(document.activeElement);
    return el && on && before.has(el) ? el : null;
  }

  // --- A block's text as offsets: each character of its text nodes, and each <br> or
  // atom as one. Formatting never changes it, so a selection outlives a rebuild.
  function leaves(el) {
    var out = [];
    var text = '';
    (function walk(p) {
      for (var c = p.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          out.push({ node: c, start: text.length, len: c.data.length });
          text += c.data;
        } else if (c.nodeType === 1) {
          if (LEAF[c.localName]) {
            out.push({ node: c, start: text.length, len: 1 });
            text += c.localName === 'br' ? '\n' : '￼';
          } else {
            walk(c);
          }
        }
      }
    })(el);
    out.text = text;
    return out;
  }

  function index(n) {
    var i = 0;
    while ((n = n.previousSibling)) i++;
    return i;
  }

  function offsetOf(el, node, off) {
    var ls = leaves(el);
    var r = document.createRange();
    for (var i = 0; i < ls.length; i++) {
      var L = ls[i];
      if (L.node === node) return L.start + (node.nodeType === 3 ? Math.min(off, L.len) : 0);
      if (L.node.nodeType === 1 && L.node.contains(node)) return L.start;
      r.setStartBefore(L.node);
      r.collapse(true);
      try {
        if (r.comparePoint(node, off) <= 0) return L.start;
      } catch (e) {
        return L.start;
      }
    }
    return ls.text.length;
  }

  // The DOM position of offset n: inside a text node where there is one; forward, the
  // start of a following node rather than the end of a preceding one.
  function pointAt(el, n, forward) {
    var ls = leaves(el);
    var best = null;
    for (var i = 0; i < ls.length; i++) {
      var L = ls[i];
      if (L.start > n) break;
      if (L.node.nodeType === 3) {
        if (n <= L.start + L.len) {
          best = { node: L.node, off: n - L.start };
          if (!forward) return best;
        }
      } else if (L.start === n) {
        return best || { node: L.node.parentNode, off: index(L.node) };
      }
    }
    return best || { node: el, off: el.childNodes.length };
  }

  function selOffsets(el) {
    var s = getSelection();
    if (!s.rangeCount) return null;
    var r = s.getRangeAt(0);
    if (!r.intersectsNode(el)) return null;
    var a = el.contains(r.startContainer) ? offsetOf(el, r.startContainer, r.startOffset) : 0;
    var b = el.contains(r.endContainer) ? offsetOf(el, r.endContainer, r.endOffset)
      : leaves(el).text.length;
    return [a, b];
  }

  function setSel(el, a, b) {
    var p = pointAt(el, a, a !== b);
    var q = a === b ? p : pointAt(el, b, false);
    var r = document.createRange();
    r.setStart(p.node, p.off);
    r.setEnd(q.node, q.off);
    var s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  // The nearest (or outermost) element around n, below the block, named in set.
  function inSet(n, el, set) {
    for (var x = n.nodeType === 1 ? n : n.parentNode; x && x !== el; x = x.parentNode) {
      if (set.indexOf(x.localName) >= 0) return x;
    }
    return null;
  }
  function outermost(n, el, set) {
    var hit = null;
    for (var x = n.nodeType === 1 ? n : n.parentNode; x && x !== el; x = x.parentNode) {
      if (set.indexOf(x.localName) >= 0) hit = x;
    }
    return hit;
  }

  // Whether all the text in [a, b) (spaces aside) is inside one of set's elements.
  function allOn(el, a, b, set) {
    var ls = leaves(el);
    var any = false;
    for (var i = 0; i < ls.length; i++) {
      var L = ls[i];
      var s = Math.max(a, L.start);
      var e = Math.min(b, L.start + L.len);
      if (L.node.nodeType !== 3 || s >= e || !/\S/.test(ls.text.slice(s, e))) continue;
      if (!inSet(L.node, el, set)) return false;
      any = true;
    }
    return any;
  }

  function wordAt(el, n) {
    var t = leaves(el).text;
    var a = n;
    var b = n;
    while (a > 0 && WORD.test(t[a - 1])) a--;
    while (b < t.length && WORD.test(t[b])) b++;
    while (a < b && /['’-]/.test(t[a])) a++;
    while (b > a && /['’-]/.test(t[b - 1])) b--;
    return a < b ? [a, b] : null;
  }

  function trimmed(el, a, b) {
    var t = leaves(el).text;
    while (a < b && /\s/.test(t[a])) a++;
    while (b > a && /\s/.test(t[b - 1])) b--;
    return [a, b];
  }

  function unwrapEl(x) {
    var p = x.parentNode;
    while (x.firstChild) p.insertBefore(x.firstChild, x);
    p.removeChild(x);
  }
  function filled(n) {
    return /\S/.test(n.textContent) || !!n.querySelector('br,img,svg,math,picture');
  }

  function splitAt(el, n) {
    var ls = leaves(el);
    for (var i = 0; i < ls.length; i++) {
      var L = ls[i];
      if (L.node.nodeType === 3 && L.start < n && n < L.start + L.len) {
        L.node.splitText(n - L.start);
        return;
      }
    }
  }

  // Puts the text in [a, b) inside a new tag: each run of whole nodes the range covers
  // gets one (a range across a link's end gives one inside the link and one after it),
  // runs that already have the formatting are left alone, the same formatting inside a
  // new element is dropped, and a new element next to a bare one of its kind joins it.
  function wrap(el, a, b, tag, attrs, set) {
    splitAt(el, a);
    splitAt(el, b);
    var inside = [];
    leaves(el).forEach(function (L) {
      if (L.start >= a && L.start + L.len <= b && L.len) inside.push(L.node);
    });
    function info(n) { // {any: has text, all: all of it selected, some: any of it selected}
      if (n.nodeType === 3 || (n.nodeType === 1 && LEAF[n.localName])) {
        var any = n.nodeType === 1 || n.data.length > 0;
        var hit = inside.indexOf(n) >= 0;
        return { any: any, all: hit || !any, some: hit };
      }
      var r = { any: false, all: true, some: false };
      if (n.nodeType !== 1) return r;
      for (var c = n.firstChild; c; c = c.nextSibling) {
        var x = info(c);
        if (x.any) {
          r.any = true;
          if (!x.all) r.all = false;
        }
        if (x.some) r.some = true;
      }
      return r;
    }
    function done(n) {
      if (n.nodeType === 3) return !/\S/.test(n.data) || !!inSet(n, el, set);
      if (n.nodeType !== 1 || inSet(n, el, set)) return true;
      for (var c = n.firstChild; c; c = c.nextSibling) if (!done(c)) return false;
      return true;
    }
    var runs = [];
    (function collect(p) {
      var run = [];
      var gap = [];
      for (var c = p.firstChild; c; c = c.nextSibling) {
        var x = info(c);
        if (!x.any) {
          if (run.length) gap.push(c);
          continue;
        }
        if (x.all) {
          run = run.concat(gap, [c]);
          gap = [];
          continue;
        }
        if (run.length) runs.push(run);
        run = [];
        gap = [];
        if (x.some) collect(c);
      }
      if (run.length) runs.push(run);
    })(el);
    runs.forEach(function (run) {
      if (run.every(done)) return;
      var w = document.createElement(tag);
      Object.keys(attrs || {}).forEach(function (k) { w.setAttribute(k, attrs[k]); });
      run[0].parentNode.insertBefore(w, run[0]);
      run.forEach(function (n) { w.appendChild(n); });
      set.forEach(function (name) {
        Array.prototype.slice.call(w.querySelectorAll(name)).forEach(unwrapEl);
      });
      shed(w);
      if (!attrs) join(w);
    });
  }

  // Moves spaces at the edges of a formatting element out of it: <b>word</b> and a space,
  // not <b>word </b>.
  function shed(E) {
    var f = E.firstChild;
    var m = f && f.nodeType === 3 && /^\s+/.exec(f.data);
    if (m && (m[0].length < f.data.length || f.nextSibling)) { // never empty E
      if (m[0].length < f.data.length) f.splitText(m[0].length);
      E.parentNode.insertBefore(f, E);
    }
    var l = E.lastChild;
    var n = l && l.nodeType === 3 && /\s+$/.exec(l.data);
    if (n && (n[0].length < l.data.length || l.previousSibling)) {
      var sp = n[0].length < l.data.length ? l.splitText(l.data.length - n[0].length) : l;
      E.parentNode.insertBefore(sp, E.nextSibling);
    }
  }

  function bare(x, w) {
    return x && x.nodeType === 1 && x.localName === w.localName && !x.attributes.length;
  }
  function join(w) {
    var p = w.previousSibling;
    if (bare(p, w)) {
      while (w.firstChild) p.appendChild(w.firstChild);
      w.parentNode.removeChild(w);
      w = p;
    }
    var n = w.nextSibling;
    if (bare(n, w)) {
      while (n.firstChild) w.appendChild(n.firstChild);
      n.parentNode.removeChild(n);
    }
  }

  // Takes set's elements off the text in [a, b): an element reaching outside the range is
  // split at its ends, so the text outside keeps its formatting.
  function strip(el, a, b, set) {
    for (var guard = 0; guard < 500; guard++) {
      var ls = leaves(el);
      var E = null;
      for (var i = 0; i < ls.length && !E; i++) {
        if (ls[i].start < b && ls[i].start + ls[i].len > a) E = outermost(ls[i].node, el, set);
      }
      if (!E) return;
      var es = -1;
      var ee = -1;
      ls.forEach(function (L) {
        if (!E.contains(L.node)) return;
        if (es < 0) es = L.start;
        ee = L.start + L.len;
      });
      var s = Math.max(a, es);
      var t = Math.min(b, ee);
      var p;
      var tail = document.createRange();
      if (t >= ee) {
        tail.setStart(E, E.childNodes.length);
      } else {
        p = pointAt(el, t, false);
        tail.setStart(p.node, p.off);
      }
      tail.setEnd(E, E.childNodes.length);
      var T = tail.extractContents();
      var mid = document.createRange();
      if (s <= es) {
        mid.setStart(E, 0);
      } else {
        p = pointAt(el, s, true);
        mid.setStart(p.node, p.off);
      }
      mid.setEnd(E, E.childNodes.length);
      var M = mid.extractContents();
      var parent = E.parentNode;
      var next = E.nextSibling;
      parent.insertBefore(M, next);
      if (filled(T)) {
        var E2 = E.cloneNode(false);
        E2.appendChild(T);
        parent.insertBefore(E2, next);
        shed(E2);
      } else {
        parent.insertBefore(T, next);
      }
      if (!filled(E)) unwrapEl(E);
      else shed(E);
    }
  }

  // --- Undo: snapshots of the block (its HTML and selection), one per typing burst or
  // per command. Typing stays plain text, so the browser's own undo is not used.
  function snapshot(el) {
    return { html: el.innerHTML, sel: selOffsets(el) };
  }
  function push(el, s) {
    if (!hist || hist.el !== el) return;
    hist.undo.push(s);
    if (hist.undo.length > 300) hist.undo.shift();
    hist.redo = [];
    hist.kind = 'step';
  }
  function remember(el, kind) {
    if (!hist || hist.el !== el) return;
    var now = Date.now();
    if (kind !== hist.kind || now - hist.t > 1000) {
      hist.undo.push(snapshot(el));
      if (hist.undo.length > 300) hist.undo.shift();
    }
    hist.redo = [];
    hist.kind = kind;
    hist.t = now;
  }
  function undo(el, redo) {
    if (!hist || hist.el !== el) return;
    var from = redo ? hist.redo : hist.undo;
    var to = redo ? hist.undo : hist.redo;
    if (!from.length) return;
    to.push(snapshot(el));
    var s = from.pop();
    el.innerHTML = s.html;
    if (s.sel) setSel(el, s.sel[0], s.sel[1]);
    hist.kind = null;
    sync();
  }

  // --- Commands

  function run(cmd) {
    var el = editing();
    if (!el) return;
    if (cmd === 'undo' || cmd === 'redo') undo(el, cmd === 'redo');
    else if (cmd === 'delete') removeBlock(el);
    else if (cmd === 'link') editLink(el);
    else if (SETS[cmd]) format(el, cmd);
  }

  // Bold, italic or code on (or off) the selection, or the word around the caret; clear
  // takes them all off.
  function format(el, kind) {
    var o = selOffsets(el);
    if (!o) return;
    var a = o[0];
    var b = o[1];
    if (a === b) {
      var w = wordAt(el, a);
      if (!w) {
        say('Select some text first', 'note');
        return;
      }
      a = w[0];
      b = w[1];
    }
    var t = trimmed(el, a, b);
    if (t[0] >= t[1]) return;
    var set = SETS[kind];
    var s0 = snapshot(el);
    if (kind === 'clear' || allOn(el, t[0], t[1], set)) strip(el, t[0], t[1], set);
    else wrap(el, t[0], t[1], MAKE[kind], null, set);
    el.normalize();
    if (el.innerHTML !== s0.html) push(el, s0);
    if (o[0] === o[1]) setSel(el, o[0], o[0]);
    else setSel(el, t[0], t[1]);
    sync();
  }

  function linkAt(el, a, b) {
    var s = getSelection();
    if (a === b) return s.rangeCount ? inSet(s.getRangeAt(0).startContainer, el, ['a']) : null;
    var ls = leaves(el);
    for (var i = 0; i < ls.length; i++) {
      if (ls[i].start < b && ls[i].start + ls[i].len > a) {
        var x = inSet(ls[i].node, el, ['a']);
        if (x) return x;
      }
    }
    return null;
  }

  // A link's address as typed: an email gets mailto:, www. gets https://; script and data
  // addresses are refused (null).
  function cleanUrl(u) {
    u = u.trim();
    if (!u) return '';
    if (/^(javascript|data|vbscript):/i.test(u.replace(/[\s\u0000-\u001f]/g, ''))) return null;
    if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(u)) return 'mailto:' + u;
    if (/^www\./i.test(u)) return 'https://' + u;
    return /\s/.test(u) ? null : u;
  }

  // A link on the selection (or the word at the caret), or, in a link, its new address
  // (empty removes it).
  function editLink(el) {
    if (el.closest('a')) {
      say('All of this text is one link: change its address in the HTML', 'note');
      return;
    }
    var o = selOffsets(el);
    if (!o) return;
    var a = o[0];
    var b = o[1];
    var link = linkAt(el, a, b);
    if (!link) {
      if (a === b) {
        var w = wordAt(el, a);
        if (!w) {
          say('Select the text to link first', 'note');
          return;
        }
        a = w[0];
        b = w[1];
      }
      var t = trimmed(el, a, b);
      a = t[0];
      b = t[1];
      if (a >= b) return;
    }
    var old = link ? link.getAttribute('href') || '' : '';
    var url;
    // A blur while the prompt is up (the window losing focus to it) is not the end of the
    // edit. Released as soon as it closes: a timer can be held back for seconds in a
    // background tab, and the next click away would not save.
    hold = el;
    try {
      url = prompt(link ? 'Link address (empty removes the link):' : 'Link address:', old);
    } finally {
      hold = null;
    }
    if (document.activeElement !== el) el.focus();
    setSel(el, o[0], o[1]);
    if (url === null) return;
    var href = cleanUrl(url);
    if (href === null) {
      say('Not a link address: ' + url.trim(), 'bad');
      return;
    }
    if (link ? href === old : !href) return;
    var s0 = snapshot(el);
    if (!link) wrap(el, a, b, 'a', { href: href }, ['a']);
    else if (href) link.setAttribute('href', href);
    else unwrapEl(link);
    el.normalize();
    push(el, s0);
    if (link) setSel(el, o[0], o[1]);
    else setSel(el, a, b);
    sync();
  }

  // The bar's buttons: on while a block is being edited, pressed where the selection (or
  // caret) has their formatting.
  function sync() {
    var el = editing();
    var o = el && selOffsets(el);
    var s = getSelection();
    buttons.forEach(function (bt) {
      var cmd = bt.getAttribute('data-cmd');
      bt.disabled = !o;
      if (!bt.hasAttribute('aria-pressed')) return;
      var pressed = false;
      if (o && cmd === 'link') {
        pressed = !!linkAt(el, o[0], o[1]);
      } else if (o && o[0] === o[1]) {
        pressed = !!(s.rangeCount && inSet(s.getRangeAt(0).startContainer, el, SETS[cmd]));
      } else if (o) {
        pressed = allOn(el, o[0], o[1], SETS[cmd]);
      }
      bt.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    });
    var u = lastUndo();
    undoButton.disabled = !on || !u;
    undoButton.title = u ? 'Put back ' + u.gone + ' (' + MOD + 'Z with no text being edited)' : UNDO_TITLE;
  }
  var syncing = 0;
  document.addEventListener('selectionchange', function () {
    if (!syncing) syncing = requestAnimationFrame(function () { syncing = 0; sync(); });
  });

  // A line break: a <br>, or in a <pre> a newline as text (insertText makes a <br> in
  // Chromium, a <div> in WebKit). At the very end a lone break draws no new line and the
  // caret slips back before it, so a second one holds the line (the server drops
  // trailing breaks an edit added).
  function lineBreak(el) {
    var s = getSelection();
    if (!s.rangeCount) return;
    var r = s.getRangeAt(0);
    r.deleteContents();
    var rest = document.createRange();
    rest.setStart(r.endContainer, r.endOffset);
    rest.setEnd(el, el.childNodes.length);
    var last = !rest.toString() && !rest.cloneContents().querySelector('br');
    if (el.closest('pre')) {
      var t = document.createTextNode(last ? '\n\n' : '\n');
      r.insertNode(t);
      r.setStart(t, 1);
    } else {
      var br = document.createElement('br');
      r.insertNode(br);
      if (last) br.parentNode.insertBefore(document.createElement('br'), br.nextSibling);
      r.setStartAfter(br);
    }
    r.collapse(true);
    s.removeAllRanges();
    s.addRange(r);
  }

  // HTML as this browser writes it, so the next save compares like with like.
  function canon(html) {
    var t = document.createElement('template');
    t.innerHTML = html;
    return t.innerHTML;
  }

  // A request to the server; the answer's JSON, or {ok: false, error} when there is none.
  function post(route, obj) {
    return fetch('/__edline/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj)
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; });
    }, function (err) {
      return { ok: false, error: 'edline is not answering (' + err.message + ')' };
    });
  }

  function commit(el) {
    var b = before.get(el);
    before.delete(el);
    var a = el.innerHTML;
    if (a === b) return;
    el.classList.remove('edline-ok', 'edline-bad');
    pending++;
    say('Saving…');
    var body = { file: file, id: +el.getAttribute('data-edline'), before: b, after: a };
    queue = queue.then(function () {
      return post('save', body)
        .then(function (j) {
          if (!j.ok) throw new Error(j.error || 'not saved');
          if (document.activeElement === el) {
            if (before.has(el)) before.set(el, canon(j.inner)); // what the file now holds
          } else if (j.inner !== el.innerHTML) {
            el.innerHTML = j.inner;
          }
          el.classList.add('edline-ok');
          setTimeout(function () { el.classList.remove('edline-ok'); }, 1200);
          say(j.changed ? 'Saved to ' + file.slice(1) : 'No change', 'ok');
        })
        .catch(function (err) {
          el.classList.add('edline-bad');
          say('Not saved: ' + err.message, 'bad');
        })
        .then(function () { pending--; });
    });
  }

  // --- Deleting a block, and putting it back. Either reloads the page, so the blocks'
  // numbers match the file again.
  function undos() {
    try { return JSON.parse(sessionStorage.getItem(UNDO)) || []; } catch (e) { return []; }
  }
  function setUndos(list) {
    try { sessionStorage.setItem(UNDO, JSON.stringify(list.slice(-20))); } catch (e) { /* lost at reload */ }
  }
  function lastUndo() {
    var mine = undos().filter(function (u) { return u.file === file; });
    return mine[mine.length - 1] || null;
  }
  function reload(text) {
    try { sessionStorage.setItem(FLASH, text); } catch (e) { /* no message after it */ }
    location.reload();
  }

  // Deletes the block being edited from the file, dropping any typing in it first; when
  // more than the block would go, the server says what, and asks.
  function removeBlock(el) {
    var b = before.get(el);
    var typed = el.innerHTML;
    var body = { file: file, id: +el.getAttribute('data-edline'), before: b };
    before.delete(el);
    el.innerHTML = b;
    el.blur();
    // Back to editing the block, with the typing, when nothing was deleted.
    function resume() {
      var a = document.activeElement;
      if (!on || (a && a !== document.body && a !== host)) return;
      el.innerHTML = typed;
      el.focus();
      before.set(el, b);
    }
    function ask() {
      return post('delete', body).then(function (j) {
        if (!j.ask) return j;
        if (!confirm(j.ask)) return null;
        body.sure = j.sure;
        return ask();
      });
    }
    pending++;
    say('Deleting…');
    queue = queue.then(ask).then(function (j) {
      pending--;
      if (!j) {
        resume();
        say('Not deleted', 'note');
      } else if (!j.ok) {
        resume();
        el.classList.add('edline-bad');
        say('Not deleted: ' + (j.error || 'no answer'), 'bad');
      } else {
        setUndos(undos().concat([{ file: file, token: j.undo, gone: j.gone }]));
        reload('Deleted ' + j.gone + ' from ' + file.slice(1) + ' · ' + MOD + 'Z or Undo puts it back');
      }
    });
  }

  // Puts back the last block deleted on this page, if the text around it is still there.
  function undoDelete() {
    var u = on && lastUndo();
    if (!u) return;
    var el = editing();
    if (el) el.blur(); // its edit is saved first
    pending++;
    say('Putting it back…');
    queue = queue.then(function () {
      return post('undo', { token: u.token });
    }).then(function (j) {
      pending--;
      setUndos(undos().filter(function (x) { return x.token !== u.token; }));
      if (j.ok) reload('Put back ' + u.gone + ' in ' + file.slice(1));
      else {
        say('Not put back: ' + (j.error || 'no answer'), 'bad');
        sync();
      }
    });
  }

  document.addEventListener('focusin', function (e) {
    var el = block(e.target);
    if (el && on && !before.has(el)) {
      before.set(el, el.innerHTML);
      hist = { el: el, undo: [], redo: [], kind: null, t: 0 };
    }
    sync();
  });
  document.addEventListener('focusout', function (e) {
    var el = block(e.target);
    if (el && el === hold) return;
    if (el && before.has(el)) commit(el);
    setTimeout(sync, 0);
  });
  document.addEventListener('keydown', function (e) {
    var el = block(e.target);
    var k = (e.key || '').toLowerCase();
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && k === 's') {
      e.preventDefault();
      if (el) el.blur();
      return;
    }
    var mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    // With no text being edited, undo puts back the last block deleted on this page
    // (not in a form field of the page's, or the bar's page list).
    var t0 = e.composedPath ? e.composedPath()[0] : e.target;
    if (!el && on && mod && !e.altKey && !e.shiftKey && k === 'z' && lastUndo() &&
        !(t0 && (t0.isContentEditable || /^(input|textarea|select)$/.test(t0.localName)))) {
      e.preventDefault();
      undoDelete();
      return;
    }
    if (!el || !on) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (before.has(el)) el.innerHTML = before.get(el);
      el.blur();
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (e.shiftKey || el.closest('pre')) {
        var s0 = snapshot(el);
        lineBreak(el);
        push(el, s0);
      } else {
        el.blur();
      }
    } else if (mod && !e.altKey && KEYS[(e.shiftKey ? 'S' : '') + k]) {
      e.preventDefault();
      run(KEYS[(e.shiftKey ? 'S' : '') + k]);
    }
  }, true);
  // Typing: an undo step per burst. Undo and redo from a menu, and the browser's own
  // formatting (a menu, the touch bar), go through the commands here.
  document.addEventListener('beforeinput', function (e) {
    var el = block(e.target);
    if (!el || !on || !before.has(el)) return;
    var t = e.inputType || '';
    if (t === 'historyUndo' || t === 'historyRedo') {
      e.preventDefault();
      undo(el, t === 'historyRedo');
    } else if (/^format/.test(t)) {
      e.preventDefault();
      if (t === 'formatBold' || t === 'formatItalic') run(t === 'formatBold' ? 'bold' : 'italic');
    } else {
      remember(el, /^delete/.test(t) ? 'delete' : 'insert');
    }
  }, true);
  document.addEventListener('paste', function (e) {
    var el = block(e.target);
    if (!el || !on) return;
    e.preventDefault();
    var t = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!el.closest('pre')) t = t.replace(/\s*[\r\n]+\s*/g, ' ');
    var s0 = snapshot(el);
    document.execCommand('insertText', false, t);
    if (el.innerHTML !== s0.html) push(el, s0);
  }, true);
  document.addEventListener('drop', function (e) {
    if (on && block(e.target)) e.preventDefault();
  }, true);
  document.addEventListener('click', function (e) {
    var a = on && e.target.closest && e.target.closest('a[href]');
    if (!a || !block(a)) return;
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) {
      if (document.activeElement) document.activeElement.blur();
      queue.then(function () { location.href = a.href; });
    }
  }, true);
  window.addEventListener('beforeunload', function (e) {
    var el = block(document.activeElement);
    if (pending || (el && before.has(el) && el.innerHTML !== before.get(el))) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  setOn(on);
  var flash = null;
  try {
    flash = sessionStorage.getItem(FLASH);
    sessionStorage.removeItem(FLASH);
  } catch (e) { /* none */ }
  if (flash && on) say(flash, 'ok', 8000);
}

// The tags bold and italic write: --bold and --italic, else the one the pages use more
// (bare tags only: <i class="icon"> is not italics), else <strong> and <em>.
function preferred() {
  const n = { b: 0, strong: 0, i: 0, em: 0 };
  for (const p of pages().slice(0, 200)) {
    let s;
    try { s = fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch (e) { continue; }
    for (const m of s.matchAll(/<(b|strong|i|em)>/gi)) n[m[1].toLowerCase()]++;
  }
  return {
    bold: BOLD || (n.b > n.strong ? 'b' : 'strong'),
    italic: ITALIC || (n.i > n.em ? 'i' : 'em'),
  };
}

function clientScript() {
  const cfg = Object.assign({ pages: pages() }, preferred());
  return '(' + client.toString() + ')(' + JSON.stringify(cfg) + ');\n';
}

// --- HTTP ------------------------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
};

// The pages' own scripts stay off while editing: only the editor's script, by its nonce,
// runs (so analytics count nothing, and no script changes the text being edited).
// --scripts lets them run.
function csp(nonce) {
  if (SCRIPTS) return "object-src 'none'; base-uri 'none'";
  return "script-src 'nonce-" + nonce + "'; connect-src 'self'; object-src 'none'; base-uri 'none'";
}

function send(res, status, body, type, headers) {
  res.writeHead(status, Object.assign({
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  }, headers));
  res.end(body);
}

// The file for a URL path, if it is under the folder: no dotfiles or '..', and no
// symbolic link that leads outside it.
function inRoot(rel) {
  if (rel.split('/').some(seg => seg.startsWith('.'))) return null;
  const file = path.join(ROOT, rel);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  let real;
  let root;
  try {
    real = fs.realpathSync(file);
    root = fs.realpathSync(ROOT);
  } catch (e) {
    return file; // not there: a 404 later
  }
  return real === root || real.startsWith(root + path.sep) ? file : null;
}

function stat(file) {
  try { return fs.statSync(file); } catch (e) { return null; }
}

const PAGE_STYLE = '<body style="font:16px/1.5 system-ui,sans-serif;max-width:40em;margin:3em auto;' +
  'padding:0 16px">';

function phpNotice(rel) {
  const file = path.join(path.relative(process.cwd(), ROOT), rel.replace(/\/$/, '/index.php'));
  return '<!doctype html><meta charset="utf-8"><title>PHP page</title>' + PAGE_STYLE +
    '<h1 style="font-size:22px">edline does not open PHP pages</h1>' +
    '<p><code>' + escAttr(rel) + '</code> is PHP, which edline does not run: edit it in a text ' +
    'editor (<code>' + escAttr(file) + '</code>).</p><p><a href="/">Back to the site</a></p>';
}

// A folder with no index page: its pages, as links.
function listing(rel) {
  const list = pages().filter(p => p.startsWith(rel));
  return '<!doctype html><meta charset="utf-8"><title>' + escAttr(rel) + '</title>' + PAGE_STYLE +
    '<h1 style="font-size:22px">Pages in ' + escAttr(rel) + '</h1>' +
    (list.length ? '<ul>' + list.map(p => '<li><a href="' + escAttr(encodeURI(p)) + '">' +
      escAttr(p.slice(rel.length)) + '</a></li>').join('') + '</ul>'
      : '<p>No .html pages here.</p>');
}

function handle(req, res) {
  const host = req.headers.host;
  if (host !== 'localhost:' + PORT && host !== '127.0.0.1:' + PORT) return send(res, 403, 'Forbidden');
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__edline/edit.js') return send(res, 200, clientScript(), TYPES['.js']);
  if (url.pathname === '/__edline/save') return jsonRoute(req, res, saveRequest);
  if (url.pathname === '/__edline/delete') return jsonRoute(req, res, deleteRequest);
  if (url.pathname === '/__edline/undo') return jsonRoute(req, res, undoRequest);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'GET only');
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (e) { return send(res, 400, 'Bad path'); }
  let file = inRoot(rel);
  let st = file && stat(file);
  if (st && st.isDirectory()) {
    if (!rel.endsWith('/')) return send(res, 301, '', null, { Location: encodeURI(rel) + '/' });
    const index = ['index.html', 'index.htm'].find(f => stat(path.join(file, f)));
    if (index) {
      file = path.join(file, index);
      st = stat(file);
    } else if (stat(path.join(file, 'index.php'))) {
      return send(res, 200, phpNotice(rel), TYPES['.html']);
    } else {
      return send(res, 200, listing(rel), TYPES['.html']);
    }
  }
  if (!st || !st.isFile()) return send(res, 404, 'Not found: ' + rel);
  const ext = path.extname(file).toLowerCase();
  if (ext === '.php') return send(res, 200, phpNotice(rel), TYPES['.html']);
  if (PAGE.test(file)) {
    const page = '/' + path.relative(ROOT, file).split(path.sep).join('/');
    const nonce = crypto.randomBytes(16).toString('base64');
    const body = instrument(fs.readFileSync(file, 'utf8'), page, nonce);
    return send(res, 200, req.method === 'HEAD' ? '' : body, TYPES[ext],
      { 'Content-Security-Policy': csp(nonce) });
  }
  send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(file), TYPES[ext] || 'application/octet-stream');
}

function short(s) {
  s = s.replace(/\s+/g, ' ').trim();
  return JSON.stringify(s.length > 70 ? s.slice(0, 67) + '...' : s);
}

// A POST from the editor's own page (its Origin) as JSON: fn gets the request's object
// and returns the answer's fields.
function jsonRoute(req, res, fn) {
  const reply = (status, obj) => send(res, status, JSON.stringify(obj), TYPES['.json']);
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'POST only' });
  if (req.headers.origin !== 'http://' + req.headers.host) return reply(403, { ok: false, error: 'bad origin' });
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) {
    return reply(415, { ok: false, error: 'JSON only' });
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', d => {
    body += d;
    if (body.length > 1 << 20) req.destroy();
  });
  req.on('end', () => {
    try {
      let q;
      try { q = JSON.parse(body); } catch (e) { throw new HttpError(400, 'bad JSON'); }
      if (!q || typeof q !== 'object') throw new HttpError(400, 'bad request');
      reply(200, Object.assign({ ok: true }, fn(q)));
    } catch (e) {
      if (!e.status) console.error(e);
      reply(e.status || 500, { ok: false, error: e.status ? e.message : 'server error: ' + e.message });
    }
  });
}

// The file of a page a request names, if it is a page under the folder.
function pageFile(name) {
  const file = PAGE.test(name) && inRoot(name);
  if (!file || !stat(file)) throw new HttpError(404, 'no such page: ' + name);
  return file;
}

function saveRequest(q) {
  if (typeof q.file !== 'string' || !Number.isInteger(q.id) ||
      typeof q.before !== 'string' || typeof q.after !== 'string') {
    throw new HttpError(400, 'bad request');
  }
  const r = save(pageFile(q.file), q.id, q.before, q.after);
  if (r.changed) {
    const shown = r.edits.slice(0, 3).map(([o, n]) => short(o) + ' -> ' + short(n)).join('; ');
    const more = r.edits.length > 3 ? ' (and ' + (r.edits.length - 3) + ' more)' : '';
    console.log('saved ' + q.file.slice(1) + ': ' + shown + more);
  }
  return { changed: r.changed, inner: r.inner };
}

// What deletes removed, to put back, by a random token the page keeps (sessionStorage):
// in memory only, the latest UNDO_MAX.
const UNDOS = new Map();
const UNDO_MAX = 100;

function deleteRequest(q) {
  if (typeof q.file !== 'string' || !Number.isInteger(q.id) || typeof q.before !== 'string' ||
      (q.sure !== undefined && typeof q.sure !== 'string')) {
    throw new HttpError(400, 'bad request');
  }
  const file = pageFile(q.file);
  const r = remove(file, q.id, q.before, q.sure);
  if (r.ask) return { ok: false, ask: r.ask, sure: r.sure };
  const token = crypto.randomBytes(16).toString('hex');
  UNDOS.set(token, { file, page: q.file, rec: r.undo });
  if (UNDOS.size > UNDO_MAX) UNDOS.delete(UNDOS.keys().next().value);
  console.log('deleted from ' + q.file.slice(1) + ': ' + short(r.undo.text));
  return { gone: r.gone, undo: token };
}

function undoRequest(q) {
  if (typeof q.token !== 'string') throw new HttpError(400, 'bad request');
  const u = UNDOS.get(q.token);
  if (!u) {
    throw new HttpError(410, 'edline no longer has it (it was restarted since). Restore it from ' +
      'git (git diff shows it).');
  }
  UNDOS.delete(q.token); // tried once: if the text around it has changed, git it is
  restore(u.file, u.rec);
  console.log('put back in ' + u.page.slice(1) + ': ' + short(u.rec.text));
  return {};
}

if (require.main === module) {
  if (OPT.help || OPT.h) {
    console.log(USAGE);
    process.exit(0);
  }
  if (OPT.version || OPT.v) {
    console.log(VERSION);
    process.exit(0);
  }
  const st = stat(ROOT);
  const problem = OPT.bad ? 'unknown option ' + OPT.bad
    : OPT._.length > 1 || (OPT.root && OPT._.length) ? 'give one folder'
      : !['', 'b', 'strong'].includes(BOLD) ? '--bold takes b or strong'
        : !['', 'i', 'em'].includes(ITALIC) ? '--italic takes i or em'
          : !(Number.isInteger(PORT) && PORT > 0 && PORT < 65536) ? '--port takes a port number'
            : !(st && st.isDirectory()) ? 'no such folder: ' + ROOT : '';
  if (problem) {
    console.error('edline: ' + problem + '\n\n' + USAGE);
    process.exit(2);
  }
  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) send(res, 500, 'Server error');
    }
  });
  server.on('error', e => {
    if (e.code === 'EADDRINUSE') {
      console.error('edline: port ' + PORT + ' is in use: is edline already running? ' +
        '(--port picks another)');
      process.exit(1);
    }
    throw e;
  });
  server.listen(PORT, '127.0.0.1', () => {
    const n = pages().length;
    console.log('Editing ' + (path.relative(process.cwd(), ROOT) || '.') + ' (' + n +
      (n >= PAGES_MAX ? '+' : '') + ' page' + (n === 1 ? '' : 's') + '): open http://localhost:' +
      PORT + '/');
    console.log('Each edit is saved into its file as you make it: check them with `git diff`. ' +
      'Ctrl-C stops.');
  });
}

module.exports = { parse, units, tokens, diff, save, remove, restore, instrument, preferred, options };
