// Cliente da API. Dois modos com a mesma interface:
//  - server: fala com o servidor Node (produção);
//  - demo: guarda as salas no localStorage do navegador (só demonstração);
//  - p2p: sem servidor; o navegador do professor guarda a sala e os alunos se
//    conectam direto a ele (GitHub Pages). Veja p2p.js.

import { createP2PApi } from './p2p.js?v=2.1.5';

const cfg = window.CLASSPORTAL_CONFIG || { mode: 'server', apiBase: '' };

/** Aba de teste "ver como aluno" (?teste=1): age como um aparelho de aluno. */
export const isTestTab = new URLSearchParams(window.location.search).get('teste') === '1';
export const mode = cfg.mode;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const isDemo = cfg.mode === 'demo';

/* ------------------------------------------------------------------ */
/* Modo servidor                                                       */
/* ------------------------------------------------------------------ */

function serverApi(apiBase) {
  const base = (apiBase || '').replace(/\/$/, '');

  async function request(method, path, { token, json, form, query } = {}) {
    const url = new URL(base + path, window.location.href);
    if (query) Object.entries(query).forEach(([k, v]) => v !== undefined && url.searchParams.set(k, v));
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (json) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) {
      body = form;
    }
    let res;
    try {
      res = await fetch(url, { method, headers, body, cache: 'no-store' });
    } catch {
      throw new ApiError(0, 'Sem conexão com o servidor. Confira a internet e tente de novo.');
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) throw new ApiError(res.status, (data && data.error) || `Erro ${res.status}.`);
    return data;
  }

  return {
    mode: 'server',
    createRoom: (name, teacherName) => request('POST', '/api/rooms', { json: { name, teacherName } }),
    getRoom: (code) => request('GET', `/api/rooms/${encodeURIComponent(code)}`),
    join: (code, name) => request('POST', `/api/rooms/${encodeURIComponent(code)}/join`, { json: { name } }),
    listPosts: (code, token, since) =>
      request('GET', `/api/rooms/${encodeURIComponent(code)}/posts`, { token, query: { since } }),
    createPost(code, token, { text, image }) {
      const form = new FormData();
      form.append('text', text || '');
      if (image) form.append('image', image, image.name || 'imagem');
      return request('POST', `/api/rooms/${encodeURIComponent(code)}/posts`, { token, form });
    },
    deletePost: (code, token, postId) =>
      request('DELETE', `/api/rooms/${encodeURIComponent(code)}/posts/${encodeURIComponent(postId)}`, { token }),
    updateRoom: (code, token, patch) => request('PATCH', `/api/rooms/${encodeURIComponent(code)}`, { token, json: patch }),
    deleteRoom: (code, token) => request('DELETE', `/api/rooms/${encodeURIComponent(code)}`, { token }),
    mediaUrl: (url) => (url ? base + url : null),
    subscribe: () => () => {},
  };
}

/* ------------------------------------------------------------------ */
/* Modo demonstração (localStorage)                                    */
/* ------------------------------------------------------------------ */

function demoApi() {
  const KEY = 'classportal.demo.rooms';
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  const randomHex = (bytes) =>
    Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

  function readAll() {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {
      return {};
    }
  }
  function writeAll(rooms) {
    try {
      localStorage.setItem(KEY, JSON.stringify(rooms));
    } catch {
      throw new ApiError(507, 'O espaço da demonstração neste navegador acabou. Apague algumas publicações ou salas.');
    }
  }
  function getRoomOrThrow(rooms, code) {
    const room = rooms[String(code || '').toUpperCase()];
    if (!room) throw new ApiError(404, 'Sala não encontrada.');
    return room;
  }
  function auth(room, token) {
    if (token && token === room.teacherToken) return { role: 'teacher', id: 'teacher', name: room.teacherName };
    if (token && token.startsWith('S.')) {
      const [, id] = token.split('.');
      const s = room.students[id];
      if (s && s.token === token) return { role: 'student', id, name: s.name };
    }
    throw new ApiError(401, 'Acesso não autorizado a esta sala. Entre de novo com o código.');
  }
  const pub = (r) => ({ code: r.code, name: r.name, teacherName: r.teacherName, locked: r.locked, createdAt: r.createdAt });
  const pubPost = (p, viewer) => ({
    id: p.id,
    text: p.text,
    imageUrl: p.image || null,
    authorId: p.authorId,
    authorName: p.authorName,
    role: p.role,
    createdAt: p.createdAt,
    canDelete: viewer.role === 'teacher' || viewer.id === p.authorId,
  });
  const delay = (v) => new Promise((r) => setTimeout(() => r(v), 60));
  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new ApiError(400, 'Não foi possível ler a imagem.'));
      fr.readAsDataURL(blob);
    });

  return {
    mode: 'demo',
    async createRoom(name, teacherName) {
      const rooms = readAll();
      let code;
      do {
        code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join('');
      } while (rooms[code]);
      const now = new Date().toISOString();
      const room = {
        code,
        name: String(name).trim().slice(0, 80),
        teacherName: String(teacherName || 'Professor(a)').trim().slice(0, 60) || 'Professor(a)',
        createdAt: now,
        locked: false,
        rev: 1,
        teacherToken: `T.${randomHex(32)}`,
        students: {},
        posts: [],
      };
      if (!room.name) throw new ApiError(400, 'Informe o nome da sala.');
      rooms[code] = room;
      writeAll(rooms);
      return delay({ room: pub(room), token: room.teacherToken });
    },
    async getRoom(code) {
      return delay({ room: pub(getRoomOrThrow(readAll(), code)) });
    },
    async join(code, name) {
      const rooms = readAll();
      const room = getRoomOrThrow(rooms, code);
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) throw new ApiError(400, 'Informe seu nome.');
      const id = randomHex(8);
      const token = `S.${id}.${randomHex(24)}`;
      room.students[id] = { name: clean, token, joinedAt: new Date().toISOString() };
      writeAll(rooms);
      return delay({ room: pub(room), token, me: { role: 'student', id, name: clean } });
    },
    async listPosts(code, token, since) {
      const room = getRoomOrThrow(readAll(), code);
      const viewer = auth(room, token);
      if (Number(since) === room.rev) return { rev: room.rev, changed: false };
      return delay({
        rev: room.rev,
        changed: true,
        room: pub(room),
        me: viewer,
        students: viewer.role === 'teacher' ? Object.keys(room.students).length : undefined,
        posts: room.posts.map((p) => pubPost(p, viewer)),
      });
    },
    async createPost(code, token, { text, image }) {
      const imageData = image ? await blobToDataUrl(image) : null;
      const rooms = readAll();
      const room = getRoomOrThrow(rooms, code);
      const viewer = auth(room, token);
      const clean = String(text || '').trim().slice(0, 2000);
      if (!clean && !imageData) throw new ApiError(400, 'Escreva um texto ou anexe uma imagem.');
      if (room.locked && viewer.role !== 'teacher') throw new ApiError(423, 'O professor pausou as publicações nesta sala.');
      const post = {
        id: crypto.randomUUID ? crypto.randomUUID() : randomHex(16),
        text: clean,
        image: imageData,
        authorId: viewer.id,
        authorName: viewer.name,
        role: viewer.role,
        createdAt: new Date().toISOString(),
      };
      room.posts.push(post);
      room.rev += 1;
      writeAll(rooms);
      return delay({ post: pubPost(post, viewer) });
    },
    async deletePost(code, token, postId) {
      const rooms = readAll();
      const room = getRoomOrThrow(rooms, code);
      const viewer = auth(room, token);
      const idx = room.posts.findIndex((p) => p.id === postId);
      if (idx === -1) throw new ApiError(404, 'Publicação não encontrada.');
      if (viewer.role !== 'teacher' && room.posts[idx].authorId !== viewer.id) {
        throw new ApiError(403, 'Você só pode apagar suas próprias publicações.');
      }
      room.posts.splice(idx, 1);
      room.rev += 1;
      writeAll(rooms);
      return delay({ ok: true });
    },
    async updateRoom(code, token, patch) {
      const rooms = readAll();
      const room = getRoomOrThrow(rooms, code);
      if (auth(room, token).role !== 'teacher') throw new ApiError(403, 'Só o professor da sala pode fazer isso.');
      if (typeof patch.locked === 'boolean') room.locked = patch.locked;
      if (typeof patch.name === 'string' && patch.name.trim()) room.name = patch.name.trim().slice(0, 80);
      room.rev += 1;
      writeAll(rooms);
      return delay({ room: pub(room) });
    },
    async deleteRoom(code, token) {
      const rooms = readAll();
      const room = getRoomOrThrow(rooms, code);
      if (auth(room, token).role !== 'teacher') throw new ApiError(403, 'Só o professor da sala pode fazer isso.');
      delete rooms[room.code];
      writeAll(rooms);
      return delay({ ok: true });
    },
    mediaUrl: (url) => url,
    /** Avisa quando outra aba do mesmo navegador muda os dados. */
    subscribe(fn) {
      const handler = (e) => {
        if (e.key === KEY) fn();
      };
      window.addEventListener('storage', handler);
      return () => window.removeEventListener('storage', handler);
    },
  };
}

export const api =
  cfg.mode === 'demo' ? demoApi() : cfg.mode === 'p2p' ? createP2PApi({ forceRemote: isTestTab }) : serverApi(cfg.apiBase);
