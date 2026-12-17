#!/usr/bin/env node
// Checks edline's server on a temporary site: what it serves and instruments, the
// content security policy, a save, a deletion and its undo, and what it refuses
// (dotfiles, '..', a symbolic link out of the folder, another Host, a save or deletion
// without the page's Origin).
//
//   node test/server.js
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const bin = path.join(__dirname, '..', 'edline.js');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'edline-server-'));
const site = path.join(base, 'site');
fs.mkdirSync(path.join(site, 'sub'), { recursive: true });
fs.mkdirSync(path.join(site, 'notes'));
fs.writeFileSync(path.join(site, 'index.html'),
  '<!doctype html>\n<title>Home</title>\n<body>\n<h1>Hello</h1>\n<p>One <b>two</b> three.</p>\n' +
  '<script>document.title = "script ran"</script>\n</body>\n');
fs.writeFileSync(path.join(site, 'sub', 'index.htm'), '<!doctype html>\n<p>Sub page.</p>\n');
fs.writeFileSync(path.join(site, 'notes', 'a.html'), '<!doctype html>\n<p>A note.</p>\n');
fs.writeFileSync(path.join(site, '.secret'), 'secret');
fs.writeFileSync(path.join(base, 'outside.html'), '<p>Outside.</p>');
fs.symlinkSync(path.join(base, 'outside.html'), path.join(site, 'link.html'));

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log('ok   ' + name);
  else {
    failed++;
    console.log('FAIL ' + name + (detail ? '\n  ' + detail : ''));
  }
}

function request(port, opts, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(Object.assign({ host: '127.0.0.1', port }, opts), res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', d => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function start(port, extra) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [bin, site, '--port', String(port)].concat(extra || []),
      { stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.once('data', () => resolve(p));
    p.stderr.once('data', d => reject(new Error(String(d))));
  });
}

(async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const host = 'localhost:' + port;
  const server = await start(port);
  try {
    const get = p => request(port, { path: p, headers: { Host: host } });

    const home = await get('/');
    const policy = home.headers['content-security-policy'] || '';
    const nonce = (/'nonce-([^']+)'/.exec(policy) || [])[1];
    ok('home page served', home.status === 200, home.status);
    ok('blocks numbered', /<h1 data-edline="0">/.test(home.body) && /<p data-edline="1">/.test(home.body),
      home.body);
    ok('only the editor\'s script may run', !!nonce && /^script-src 'nonce-/.test(policy), policy);
    ok('the editor\'s script carries the nonce',
      home.body.includes('src="/__edline/edit.js" data-file="/index.html" nonce="' + nonce + '"'));
    ok('a new nonce each time', ((await get('/')).headers['content-security-policy'] || '') !== policy);

    const sub = await get('/sub/');
    ok('a folder\'s index.htm', sub.status === 200 && sub.body.includes('data-edline="0"'), sub.status);
    const notes = await get('/notes/');
    ok('a folder without an index lists its pages',
      notes.status === 200 && notes.body.includes('href="/notes/a.html"'), notes.body);
    ok('a folder without the slash redirects', (await get('/sub')).status === 301);

    const script = await get('/__edline/edit.js');
    ok('the editor lists every page (not symbolic links)', script.status === 200 &&
      script.body.includes('"pages":["/index.html","/notes/a.html","/sub/index.htm"]'),
      (/"pages":\[[^\]]*\]/.exec(script.body) || [])[0]);

    ok('no dotfiles', (await get('/.secret')).status === 404);
    ok('no ..', (await get('/%2e%2e/outside.html')).status === 404);
    ok('no symbolic link out of the folder', (await get('/link.html')).status === 404);
    const other = await request(port, { path: '/', headers: { Host: 'evil.example:' + port } });
    ok('another Host is refused', other.status === 403, other.status);

    const save = (headers, body) => request(port, {
      method: 'POST', path: '/__edline/save',
      headers: Object.assign({ Host: host, 'Content-Type': 'application/json' }, headers),
    }, JSON.stringify(body));
    const edit = { file: '/index.html', id: 1, before: 'One <b>two</b> three.', after: 'One <b>two</b> three, four.' };
    ok('a save without the page\'s Origin is refused', (await save({}, edit)).status === 403);
    ok('a save from another Origin is refused',
      (await save({ Origin: 'http://evil.example' }, edit)).status === 403);
    ok('a save that is not JSON is refused',
      (await save({ Origin: 'http://' + host, 'Content-Type': 'text/plain' }, edit)).status === 415);
    ok('a save to a page out of the folder is refused',
      (await save({ Origin: 'http://' + host }, Object.assign({}, edit, { file: '/link.html' }))).status === 404);
    const saved = await save({ Origin: 'http://' + host }, edit);
    ok('a save', saved.status === 200 && JSON.parse(saved.body).changed, saved.body);
    const edited = '<!doctype html>\n<title>Home</title>\n<body>\n<h1>Hello</h1>\n<p>One <b>two</b> three, four.</p>\n' +
      '<script>document.title = "script ran"</script>\n</body>\n';
    ok('the file holds the edit and nothing else', fs.readFileSync(path.join(site, 'index.html'), 'utf8') === edited);

    const post = (route, headers, body) => request(port, {
      method: 'POST', path: '/__edline/' + route,
      headers: Object.assign({ Host: host, 'Content-Type': 'application/json' }, headers),
    }, JSON.stringify(body));
    const same = { Origin: 'http://' + host };
    const gone = { file: '/index.html', id: 0, before: 'Hello' };
    ok('a delete without the page\'s Origin is refused', (await post('delete', {}, gone)).status === 403);
    ok('a delete from another Origin is refused',
      (await post('delete', { Origin: 'http://evil.example' }, gone)).status === 403);
    ok('a delete for another Host is refused', (await request(port, {
      method: 'POST', path: '/__edline/delete',
      headers: { Host: 'evil.example:' + port, Origin: 'http://evil.example:' + port, 'Content-Type': 'application/json' },
    }, JSON.stringify(gone))).status === 403);
    ok('a delete that is not JSON is refused',
      (await post('delete', Object.assign({ 'Content-Type': 'text/plain' }, same), gone)).status === 415);
    ok('a GET of the delete is refused', (await get('/__edline/delete')).status === 405);
    ok('a delete in a page out of the folder is refused',
      (await post('delete', same, Object.assign({}, gone, { file: '/link.html' }))).status === 404);
    ok('the file is untouched by the refusals',
      fs.readFileSync(path.join(site, 'index.html'), 'utf8') === edited);
    const deleted = await post('delete', same, gone);
    const token = deleted.status === 200 && JSON.parse(deleted.body).undo;
    ok('a delete', !!token && JSON.parse(deleted.body).gone === '“Hello”', deleted.body);
    ok('the file lost the block\'s line and nothing else',
      fs.readFileSync(path.join(site, 'index.html'), 'utf8') === edited.replace('<h1>Hello</h1>\n', ''));
    ok('an undo without the page\'s Origin is refused', (await post('undo', {}, { token })).status === 403);
    const back = await post('undo', same, { token });
    ok('an undo', back.status === 200 && JSON.parse(back.body).ok, back.body);
    ok('the file is as it was', fs.readFileSync(path.join(site, 'index.html'), 'utf8') === edited);
    const again = await post('undo', same, { token });
    ok('an undo only once', again.status === 410, again.status + ' ' + again.body);
  } finally {
    server.kill();
  }

  const port2 = port + 1;
  const server2 = await start(port2, ['--scripts']);
  try {
    const home = await request(port2, { path: '/', headers: { Host: 'localhost:' + port2 } });
    const policy = home.headers['content-security-policy'] || '';
    ok('--scripts lets page scripts run', !/script-src/.test(policy), policy);
  } finally {
    server2.kill();
  }

  fs.rmSync(base, { recursive: true, force: true });
  if (failed) {
    console.log(failed + ' failed');
    process.exit(1);
  }
  console.log('all passed');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
