#!/usr/bin/env node
// Checks edline's saves: each case writes a page to a temporary folder, applies one
// block's edit (the browser's innerHTML before and after, as the editor sends them) and
// compares the file with what it should be, byte for byte.
//
//   node test/save.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { save } = require('../edline.js');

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

fs.rmSync(dir, { recursive: true, force: true });
if (failed) {
  console.log(failed + ' failed');
  process.exit(1);
}
console.log('all passed');
