#!/usr/bin/env node
// Checks edline's saves and deletions: each case writes a page to a temporary folder,
// applies one block's edit (the browser's innerHTML before and after, as the editor sends
// them) or deletes one block, and compares the file with what it should be, byte for byte;
// and that undoing a deletion puts every byte back.
//
//   node test/save.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { save, remove, restore } = require('../edline.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edline-save-'));
let failed = 0;

// page: the block's source; before/after: the browser's innerHTML; want: the new source,
// or null when nothing may be written (no change, or the save refused); id: the block's
// number.
function check(name, page, before, after, want, id) {
  const file = path.join(dir, 'page.html');
  const wrap = s => '<!doctype html>\n<body>\n' + s + '\n</body>\n';
  fs.writeFileSync(file, wrap(page));
  let r;
  try {
    r = save(file, id || 0, before, after);
  } catch (e) {
    r = { changed: false, error: e.message };
  }
  let got = fs.readFileSync(file, 'utf8');
  if (r.error && want !== null) got = 'error: ' + r.error;
  const exp = wrap(want === null ? page : want);
  const ok = got === exp && (want !== null || !r.changed);
  if (!ok) {
    failed++;
    console.log('FAIL ' + name + '\n  want ' + JSON.stringify(exp) + '\n  got  ' + JSON.stringify(got));
  } else {
    console.log('ok   ' + name);
  }
}

check('text edit keeps entities and quoting',
  '<p class=x>Tom &amp; Jerry&rsquo;s <a href=\'/s\'>show</a></p>',
  'Tom &amp; Jerry’s <a href="/s">show</a>',
  'Tom &amp; Jerry’s great <a href="/s">show</a>',
  '<p class=x>Tom &amp; Jerry&rsquo;s great <a href=\'/s\'>show</a></p>');

check('bold around a link adds two tags only',
  '<p>Read <a href=/docs>the docs</a> first.</p>',
  'Read <a href="/docs">the docs</a> first.',
  '<b>Read <a href="/docs">the docs</a></b> first.',
  '<p><b>Read <a href=/docs>the docs</a></b> first.</p>');

check('the README\'s example',
  '<p>Read <a href=/docs>the docs</a> first &amp; often.</p>',
  'Read <a href="/docs">the docs</a> first &amp; often.',
  '<b>Read <a href="/docs">the docs</a></b> first &amp; often.',
  '<p><b>Read <a href=/docs>the docs</a></b> first &amp; often.</p>');

check('bold inside a link',
  '<p>See <a href=/x>our pricing</a>.</p>',
  'See <a href="/x">our pricing</a>.',
  'See <a href="/x">our <b>pricing</b></a>.',
  '<p>See <a href=/x>our <b>pricing</b></a>.</p>');

check('unbold keeps the text',
  '<p>An <strong>important</strong> point</p>',
  'An <strong>important</strong> point',
  'An important point',
  '<p>An important point</p>');

check('unbold part of a bold run',
  '<li><b>Fast, and easy to read.</b> More.</li>',
  '<b>Fast, and easy to read.</b> More.',
  '<b>Fast,</b> and easy to read. More.',
  '<li><b>Fast,</b> and easy to read. More.</li>');

check('italic and code',
  '<p>Set the dataLayer name in Settings.</p>',
  'Set the dataLayer name in Settings.',
  'Set the <code>dataLayer</code> name in <i>Settings</i>.',
  '<p>Set the <code>dataLayer</code> name in <i>Settings</i>.</p>');

check('a link\'s new address',
  '<p>See <a class=more href=\'/a\'>docs</a>.</p>',
  'See <a class="more" href="/a">docs</a>.',
  'See <a class="more" href="/b">docs</a>.',
  '<p>See <a class="more" href="/b">docs</a>.</p>');

check('a new link',
  '<p>Write to support.</p>',
  'Write to support.',
  'Write to <a href="mailto:hello@example.com">support</a>.',
  '<p>Write to <a href="mailto:hello@example.com">support</a>.</p>');

check('a link removed',
  '<p>Go <a href="/x">there</a> now</p>',
  'Go <a href="/x">there</a> now',
  'Go there now',
  '<p>Go there now</p>');

check('an empty style something else left on a link is not written',
  '<p>Go <a href=/x>there</a> now</p>',
  'Go <a href="/x">there</a> now',
  'Go <a href="/x" style="">there</a> now, fast',
  '<p>Go <a href=/x>there</a> now, fast</p>');

check('nothing but an attribute something else set writes nothing',
  '<nav><a href="/blog/">Blog</a> <a class=x href="/docs.html">Docs</a></nav>',
  '<a href="/blog/">Blog</a> <a class="x" href="/docs.html">Docs</a>',
  '<a href="/blog/" style="">Blog</a> <a class="x y" href="/docs.html" style="color: red;">Docs</a>',
  null);

check('a link\'s new address without the empty style left on it',
  '<p>See <a href=\'/a\'>docs</a>.</p>',
  'See <a href="/a">docs</a>.',
  'See <a href="/b" style="">docs</a>.',
  '<p>See <a href="/b">docs</a>.</p>');

check('line breaks and indentation in the source stay',
  '<p>\n  One line\n  and <b>two</b>\n</p>',
  '\n  One line\n  and <b>two</b>\n',
  '\n  One line\n  and <b>two</b> <i>more</i>\n',
  '<p>\n  One line\n  and <b>two</b> <i>more</i>\n</p>');

check('no change writes nothing',
  '<p>Same &amp; same</p>',
  'Same &amp; same',
  'Same &amp; same',
  null);

check('a typed space the browser made no-break is a plain space',
  '<p>one two</p>',
  'one two',
  'one&nbsp;and two',
  '<p>one and two</p>');

check('a no-break space in the source stays',
  '<p>10&nbsp;ms</p>',
  '10&nbsp;ms',
  '<b>10&nbsp;ms</b>',
  '<p><b>10&nbsp;ms</b></p>');

check('the second block, found by number',
  '<p>First</p>\n<p>Second <b>bold</b></p>',
  'Second <b>bold</b>',
  'Second bold',
  '<p>First</p>\n<p>Second bold</p>', 1);

check('text that is not in the file is refused',
  '<p>Here</p>',
  'Elsewhere',
  'Elsewhere too',
  null);

// Deletes: page, the block's number and its innerHTML in the browser, and the new source
// (null: nothing may be written). ask: the question the first try must answer, after
// which the delete is sent again, sure; without it, it must not ask.
function del(name, page, id, before, want, ask) {
  const file = path.join(dir, 'page.html');
  const wrap = s => '<!doctype html>\n<body>\n' + s + '\n</body>\n';
  fs.writeFileSync(file, wrap(page));
  let got;
  let r;
  try {
    r = remove(file, id, before);
    if (r.ask) {
      got = fs.readFileSync(file, 'utf8') !== wrap(page) ? 'written before the answer'
        : r.ask !== ask ? 'asked ' + JSON.stringify(r.ask) : null;
      if (!got) r = remove(file, id, before, r.sure);
    } else if (ask) {
      got = 'did not ask';
    }
  } catch (e) {
    r = { error: e.message };
  }
  if (!got) {
    got = fs.readFileSync(file, 'utf8');
    if (r.error && want !== null) got = 'error: ' + r.error;
    if (!r.error && want === null) got = 'deleted: ' + JSON.stringify(got);
  }
  const exp = wrap(want === null ? page : want);
  // Undo puts back every byte.
  if (got === exp && want !== null) {
    restore(file, r.undo);
    if (fs.readFileSync(file, 'utf8') !== wrap(page)) got = 'undo: ' + JSON.stringify(fs.readFileSync(file, 'utf8'));
  }
  if (got !== exp) {
    failed++;
    console.log('FAIL ' + name + '\n  want ' + JSON.stringify(exp) + '\n  got  ' + JSON.stringify(got));
  } else {
    console.log('ok   ' + name);
  }
}

del('delete a paragraph on its own line',
  '<p>One</p>\n  <p>Two &amp; two</p>\n<p>Three</p>', 1, 'Two &amp; two',
  '<p>One</p>\n<p>Three</p>');

del('delete a paragraph over several lines',
  '<p>One</p>\n<p class=x>\n  Two\n  <b>lines</b>\n</p>\n<p>Three</p>', 1, '\n  Two\n  <b>lines</b>\n',
  '<p>One</p>\n<p>Three</p>');

del('delete an element that shares its line',
  '<div><h2>Title</h2><p>Text</p></div>', 0, 'Title',
  '<div><p>Text</p></div>');

del('a list item without its end tag',
  '<ul>\n  <li>One\n  <li>Two\n  <li>Three\n</ul>', 1, 'Two\n  ',
  '<ul>\n  <li>One\n  <li>Three\n</ul>');

del('the last list item without its end tag',
  '<ul>\n  <li>One\n  <li>Two\n</ul>', 1, 'Two\n',
  '<ul>\n  <li>One\n</ul>');

del('list items without end tags on one line',
  '<ul><li>One<li>Two</ul>', 0, 'One',
  '<ul><li>Two</ul>');

del('a paragraph without its end tag',
  '<p>One\n<p>Two\n<p>Three', 1, 'Two\n',
  '<p>One\n<p>Three');

del('a table cell takes its row, asking first',
  '<table>\n  <tr><th>Saturday</th><td>7:00 to 13:00</td></tr>\n  <tr><th>Sunday</th><td>Closed</td></tr>\n</table>',
  0, 'Saturday',
  '<table>\n  <tr><th>Sunday</th><td>Closed</td></tr>\n</table>',
  'Delete the table row: “Saturday” and “7:00 to 13:00”?');

del('the last row takes the table, without asking',
  '<h2>Hours</h2>\n<table>\n  <tbody>\n    <tr><td>Closed</td></tr>\n  </tbody>\n</table>\n<p>After</p>',
  1, 'Closed',
  '<h2>Hours</h2>\n<p>After</p>');

del('the only item takes the list',
  '<p>Before</p>\n<ul>\n  <li>Only</li>\n</ul>\n<p>After</p>', 1, 'Only',
  '<p>Before</p>\n<p>After</p>');

del('a list item that held only a paragraph',
  '<ol>\n  <li><p>One</p></li>\n  <li><p>Two</p></li>\n</ol>', 0, 'One',
  '<ol>\n  <li><p>Two</p></li>\n</ol>');

del('a quote that held only a paragraph',
  '<p>Said:</p>\n<blockquote>\n  <p>Words.</p>\n</blockquote>', 1, 'Words.',
  '<p>Said:</p>');

del('a figure keeps its image',
  '<figure><img src=a.png alt=""><figcaption>A caption</figcaption></figure>', 0, 'A caption',
  '<figure><img src=a.png alt=""></figure>');

del('a figure that held only its caption goes too',
  '<figure>\n  <figcaption>Caption</figcaption>\n</figure>\n<p>After</p>', 0, 'Caption',
  '<p>After</p>');

del('a list item keeps its image',
  '<ul>\n  <li><p>Only</p><img src=a.png alt=""></li>\n</ul>', 0, 'Only',
  '<ul>\n  <li><img src=a.png alt=""></li>\n</ul>');

del('a list item that held only a paragraph goes, its list stays',
  '<ul>\n  <li><img src=a.png alt=""></li>\n  <li><p>Only</p></li>\n</ul>', 0, 'Only',
  '<ul>\n  <li><img src=a.png alt=""></li>\n</ul>');

del('an image going with the row is asked about',
  '<table>\n  <tr><td>Logo</td><td><img src=a.png alt=""></td></tr>\n  <tr><td>Next</td></tr>\n</table>',
  0, 'Logo',
  '<table>\n  <tr><td>Next</td></tr>\n</table>',
  'Delete the table row: “Logo” and more that is not text?');

del('a table row with many cells says how many more',
  '<table>\n  <tr><td>A</td><td>B</td><td>C</td><td>D</td><td>E</td></tr>\n  <tr><td>F</td></tr>\n</table>',
  2, 'C',
  '<table>\n  <tr><td>F</td></tr>\n</table>',
  'Delete the table row: “C”, “A”, “B”, “D” and 1 more?');

del('never above a section',
  '<section>\n  <p>Only</p>\n</section>', 0, 'Only',
  '<section>\n</section>');

del('a table in a list\'s only item takes the list, asking first',
  '<table>\n  <tr><td>A</td></tr>\n</table>\n<ul>\n  <li><table><tr><td>One</td><td>Two</td></tr></table></li>\n</ul>',
  1, 'One',
  '<table>\n  <tr><td>A</td></tr>\n</table>',
  'Delete the list: “One” and “Two”?');

del('a delete that would join text to the block before is refused',
  '<div><p>Intro\n<ul><li>Item</li></ul>\nMore text</div>', 1, 'Item',
  null);

del('the block found by its text when the file changed',
  '<p>New</p>\n<p>One</p>\n<p>Two</p>', 0, 'Two',
  '<p>New</p>\n<p>One</p>');

del('a block whose text is not in the file is refused',
  '<p>Here</p>', 0, 'Elsewhere',
  null);

// Undo after the file changed: put back where the text around it still meets.
function undo(name, page, id, before, change, want) {
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, page);
  let got;
  try {
    const r = remove(file, id, before);
    fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
    restore(file, r.undo);
    got = fs.readFileSync(file, 'utf8');
  } catch (e) {
    got = 'error: ' + e.message;
  }
  const exp = want === null ? 'error: the text around it has changed since. Restore it from git ' +
    '(git diff shows it).' : want;
  if (got !== exp) {
    failed++;
    console.log('FAIL ' + name + '\n  want ' + JSON.stringify(exp) + '\n  got  ' + JSON.stringify(got));
  } else {
    console.log('ok   ' + name);
  }
}

const LONG = '<p>One ' + 'and more '.repeat(12) + '</p>\n<p>Two</p>\n<p>Three ' + 'and more '.repeat(12) + '</p>\n';

undo('undo after an edit elsewhere in the file',
  '<h1>Title</h1>\n' + LONG, 2, 'Two',
  s => s.replace('Title', 'New title'),
  '<h1>New title</h1>\n' + LONG);

undo('undo after an edit near it, by the 24 characters on each side',
  LONG, 1, 'Two',
  s => s.replace('One and', 'One or'),
  LONG.replace('One and', 'One or'));

undo('undo when the text next to it changed is refused',
  LONG, 1, 'Two',
  s => s.replace('and more </p>\n<p>Three', 'and more!</p>\n<p>Three'),
  null);

fs.rmSync(dir, { recursive: true, force: true });
if (failed) {
  console.log(failed + ' failed');
  process.exit(1);
}
console.log('all passed');
