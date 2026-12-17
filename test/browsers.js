#!/usr/bin/env node
// Drives edline's editor in Chromium, Firefox and WebKit on a temporary page: bold,
// italic across a link's end, undo and redo, a link from the address prompt, the save
// when the text loses focus, and deleting a block and putting it back. Needs Playwright
// and its browsers:
//
//   npm install && npx playwright install chromium firefox webkit
//   npm run test:browsers
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pw = require('playwright');

const bin = path.join(__dirname, '..', 'edline.js');
const PORT = 20000 + Math.floor(Math.random() * 20000);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edline-browsers-'));
const SRC = '<!doctype html>\n<meta charset="utf-8">\n<body style="width:600px">\n' +
  '<p id="one">Read <a href=/docs>the docs</a> first, then the FAQ.</p>\n<p id="two">Second para.</p>\n' +
  '<div style="height:400px"></div>\n</body>\n';
// No bare <b> or <i> on the page, so bold and italic write <strong> and <em>.
const WANT = SRC.replace('<p id="one">Read <a href=/docs>the docs</a> first, then the FAQ.</p>',
  '<p id="one">Read <a href=/docs>the <em>docs</em></a> <em><strong>first</strong></em>, then the ' +
  '<a href="https://example.com/faq">FAQ</a>.</p>');

// Selects from the start of startText + startOff to endText + endOff in #one.
function select(page, startText, startOff, endText, endOff) {
  return page.evaluate(([st, so, et, eo]) => {
    const walker = document.createTreeWalker(document.getElementById('one'), NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const a = nodes.find(n => n.data.includes(st));
    const b = nodes.find(n => n.data.includes(et));
    const r = document.createRange();
    r.setStart(a, a.data.indexOf(st) + so);
    r.setEnd(b, b.data.indexOf(et) + eo);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return String(getSelection());
  }, [startText, startOff, endText, endOff]);
}
const html = page => page.evaluate(() => document.getElementById('one').innerHTML);
const msg = page => page.evaluate(() =>
  document.querySelector('body > div:last-of-type').shadowRoot.querySelector('.msg').textContent);

async function run(name) {
  fs.writeFileSync(path.join(root, 'page.html'), SRC);
  const browser = await pw[name].launch();
  const page = await browser.newPage();
  const problems = [];
  page.on('dialog', d => d.accept('https://example.com/faq'));
  page.on('pageerror', e => problems.push('page error: ' + e.message));
  await page.goto('http://localhost:' + PORT + '/page.html');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.click('#one', { position: { x: 5, y: 5 } }); // starts editing the block
  await select(page, 'first', 0, 'first', 5);
  await page.keyboard.press(mod + '+b');
  const bold = await html(page);
  if (!bold.includes('<strong>first</strong>')) problems.push('bold: ' + bold);
  await select(page, 'docs', 0, 'first', 5);
  await page.keyboard.press(mod + '+i');
  const italic = await html(page);
  await page.keyboard.press(mod + '+z');
  if (await html(page) !== bold) problems.push('undo: ' + await html(page));
  await page.keyboard.press(mod + '+Shift+z');
  if (await html(page) !== italic) problems.push('redo: ' + await html(page));
  await select(page, 'FAQ', 1, 'FAQ', 1);
  await page.keyboard.press(mod + '+k');
  await page.mouse.click(900, 300); // away from every block: saves
  for (let i = 0; i < 50 && !/Saved|Not saved/.test(await msg(page)); i++) await page.waitForTimeout(100);
  const got = fs.readFileSync(path.join(root, 'page.html'), 'utf8');
  if (got !== WANT) problems.push('file: ' + JSON.stringify(got.split('\n')[3]) + ' (' + await msg(page) + ')');
  // Delete the second paragraph (typing in it first, which goes too), then put it back.
  await page.click('#two');
  await page.keyboard.type('typed');
  let loaded = page.waitForEvent('load');
  await page.click('button[data-cmd=delete]'); // in the bar's shadow root
  await loaded;
  const gone = fs.readFileSync(path.join(root, 'page.html'), 'utf8');
  if (gone !== WANT.replace('<p id="two">Second para.</p>\n', '')) problems.push('delete: ' + JSON.stringify(gone));
  if (await page.$('#two')) problems.push('delete: the page still has the paragraph');
  loaded = page.waitForEvent('load');
  await page.keyboard.press(mod + '+z');
  await loaded;
  const back = fs.readFileSync(path.join(root, 'page.html'), 'utf8');
  if (back !== WANT) problems.push('undo: ' + JSON.stringify(back) + ' (' + await msg(page) + ')');
  await browser.close();
  console.log((problems.length ? 'FAIL ' : 'ok   ') + name);
  problems.forEach(p => console.log('  ' + p));
  return !problems.length;
}

(async () => {
  const server = spawn(process.execPath, [bin, root, '--port', String(PORT)],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(res => server.stdout.once('data', res));
  let ok = true;
  try {
    for (const name of ['chromium', 'firefox', 'webkit']) ok = (await run(name)) && ok;
  } finally {
    server.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(ok ? 'all passed' : 'some failed');
  process.exit(ok ? 0 : 1);
})();
