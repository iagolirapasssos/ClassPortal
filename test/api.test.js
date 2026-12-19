'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/app');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classportal-test-'));
let server;
let base;

// PNG 1x1 válido.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const config = {
  dataDir,
  publicDir: path.join(__dirname, '..', 'public'),
  trustProxy: false,
  corsOrigins: [],
  maxImageBytes: 1024 * 1024,
  maxPostsPerRoom: 50,
  maxStudentsPerRoom: 50,
  maxTextLength: 2000,
  rateLimits: { general: 10000, createRoom: 10000, join: 10000, post: 10000 },
};

async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) body = form;
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  const { app, store } = createApp(config);
  await store.init();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('fluxo completo: criar sala, entrar, publicar, apagar', async () => {
  const health = await call('GET', '/api/health');
  assert.equal(health.status, 200);

  const created = await call('POST', '/api/rooms', { json: { name: 'Turma <b>A</b>', teacherName: 'Prof. Ana' } });
  assert.equal(created.status, 201);
  const { code } = created.data.room;
  const teacher = created.data.token;
  assert.match(code, /^[A-Z2-9]{6}$/);
  assert.ok(teacher.startsWith('T.'));

  const info = await call('GET', `/api/rooms/${code.toLowerCase()}`);
  assert.equal(info.status, 200);
  assert.equal(info.data.room.name, 'Turma <b>A</b>'); // guardado como texto; a tela mostra como texto
  assert.equal(info.data.room.teacherKeyHash, undefined);

  const joined = await call('POST', `/api/rooms/${code}/join`, { json: { name: 'Maria' } });
  assert.equal(joined.status, 201);
  const maria = joined.data.token;
  const joao = (await call('POST', `/api/rooms/${code}/join`, { json: { name: 'João' } })).data.token;

  // Sem token não lê o mural.
  assert.equal((await call('GET', `/api/rooms/${code}/posts`)).status, 401);
  assert.equal((await call('GET', `/api/rooms/${code}/posts`, { token: 'S.x.y' })).status, 401);
  assert.equal((await call('GET', `/api/rooms/${code}/posts`, { token: 'T.' + '0'.repeat(64) })).status, 401);

  const form = new FormData();
  form.append('text', 'Minha resposta\ncom duas linhas');
  form.append('image', new Blob([PNG], { type: 'image/png' }), 'a.png');
  const p1 = await call('POST', `/api/rooms/${code}/posts`, { token: maria, form });
  assert.equal(p1.status, 201);
  assert.match(p1.data.post.imageUrl, new RegExp(`^/media/${code}/[a-f0-9]{32}\\.png$`));

  const img = await fetch(base + p1.data.post.imageUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');

  const list = await call('GET', `/api/rooms/${code}/posts`, { token: joao });
  assert.equal(list.data.posts.length, 1);
  assert.equal(list.data.posts[0].canDelete, false);
  assert.equal(list.data.posts[0].authorName, 'Maria');
  assert.equal(list.data.posts[0].authorIp, undefined);

  // Sem mudanças: resposta curta.
  const again = await call('GET', `/api/rooms/${code}/posts?since=${list.data.rev}`, { token: joao });
  assert.equal(again.data.changed, false);

  // João não apaga post da Maria; o professor apaga.
  const id = p1.data.post.id;
  assert.equal((await call('DELETE', `/api/rooms/${code}/posts/${id}`, { token: joao })).status, 403);
  assert.equal((await call('DELETE', `/api/rooms/${code}/posts/${id}`, { token: teacher })).status, 200);
  assert.equal((await fetch(base + p1.data.post.imageUrl)).status, 404);

  // Aluno não pausa nem apaga a sala.
  assert.equal((await call('PATCH', `/api/rooms/${code}`, { token: maria, json: { locked: true } })).status, 403);
  assert.equal((await call('DELETE', `/api/rooms/${code}`, { token: maria })).status, 403);

  // Sala pausada: aluno não publica, professor sim.
  assert.equal((await call('PATCH', `/api/rooms/${code}`, { token: teacher, json: { locked: true } })).status, 200);
  const blocked = new FormData();
  blocked.append('text', 'oi');
  assert.equal((await call('POST', `/api/rooms/${code}/posts`, { token: maria, form: blocked })).status, 423);
  const byTeacher = new FormData();
  byTeacher.append('text', 'Aviso do professor');
  assert.equal((await call('POST', `/api/rooms/${code}/posts`, { token: teacher, form: byTeacher })).status, 201);

  const teacherView = await call('GET', `/api/rooms/${code}/posts`, { token: teacher });
  assert.equal(teacherView.data.students, 2);
  assert.equal(teacherView.data.me.role, 'teacher');

  assert.equal((await call('DELETE', `/api/rooms/${code}`, { token: teacher })).status, 200);
  assert.equal((await call('GET', `/api/rooms/${code}`)).status, 404);
});

test('rejeita entradas inválidas e caminhos maliciosos', async () => {
  assert.equal((await call('POST', '/api/rooms', { json: { name: '   ' } })).status, 400);
  assert.equal((await call('GET', '/api/rooms/..%2F..%2Fpackage')).status, 404);
  assert.equal((await call('GET', '/api/rooms/ABC')).status, 404);
  assert.equal((await fetch(`${base}/media/AAAAAA/..%2F..%2Frooms`)).status, 404);
  assert.equal((await call('GET', '/get-room-list')).status, 404);

  const { data } = await call('POST', '/api/rooms', { json: { name: 'Sala 2' } });
  const code = data.room.code;
  const token = data.token;

  const fake = new FormData();
  fake.append('image', new Blob(['<svg onload=alert(1)>'], { type: 'image/png' }), 'x.png');
  assert.equal((await call('POST', `/api/rooms/${code}/posts`, { token, form: fake })).status, 415);

  const empty = new FormData();
  empty.append('text', '   ');
  assert.equal((await call('POST', `/api/rooms/${code}/posts`, { token, form: empty })).status, 400);

  const big = new FormData();
  big.append('image', new Blob([PNG, Buffer.alloc(1024 * 1024 + 10)], { type: 'image/png' }), 'big.png');
  assert.equal((await call('POST', `/api/rooms/${code}/posts`, { token, form: big })).status, 413);

  const bad = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
});

test('publicações simultâneas não se perdem', async () => {
  const { data } = await call('POST', '/api/rooms', { json: { name: 'Corrida' } });
  const { code } = data.room;
  const tokens = await Promise.all(
    Array.from({ length: 5 }, (_, i) => call('POST', `/api/rooms/${code}/join`, { json: { name: `Aluno ${i}` } }).then((r) => r.data.token))
  );
  await Promise.all(
    tokens.flatMap((t) =>
      [1, 2, 3].map((n) => {
        const f = new FormData();
        f.append('text', `post ${n}`);
        return call('POST', `/api/rooms/${code}/posts`, { token: t, form: f });
      })
    )
  );
  const list = await call('GET', `/api/rooms/${code}/posts`, { token: data.token });
  assert.equal(list.data.posts.length, 15);
  assert.equal(list.data.students, 5);
});

test('envia cabeçalhos de segurança e serve o site', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(res.headers.get('x-powered-by'), null);
  const html = await res.text();
  assert.match(html, /ClassPortal/);
});
