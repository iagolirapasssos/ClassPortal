// Modo sem servidor (P2P): o navegador do professor é o "servidor" da sala.
//
// - O professor guarda salas, alunos e publicações no próprio aparelho (IndexedDB).
// - Enquanto a página da sala está aberta no aparelho do professor, os alunos se
//   conectam a ela por WebRTC (PeerJS). O serviço público do PeerJS só apresenta
//   os aparelhos; as publicações vão direto de um para o outro (ou por um relé
//   TURN quando a rede da escola bloqueia a conexão direta).
// - O professor confere a chave de cada aluno, como o servidor Node faz.

const NS = 'classportal-v2-';
const PEER_SRC = new URL('../vendor/peerjs/peerjs.min.js', import.meta.url).href;
const MAX_TEXT = 2000;
const MAX_IMAGE_CHARS = 4_500_000; // ~3,3 MB de imagem em base64
const MAX_POSTS = 2000;
const MAX_STUDENTS = 500;
const MAX_CONNS = 300;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const IMAGE_RE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
// STUN do Google e relés TURN do PeerJS (UDP e TCP), para redes que bloqueiam conexão direta.
const PEER_OPTIONS = {
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      {
        urls: [
          'turn:eu-0.turn.peerjs.com:3478',
          'turn:us-0.turn.peerjs.com:3478',
          'turn:eu-0.turn.peerjs.com:3478?transport=tcp',
          'turn:us-0.turn.peerjs.com:3478?transport=tcp',
        ],
        username: 'peerjs',
        credential: 'peerjsp',
      },
    ],
  },
};
const MUTATING = new Set(['join', 'createPost', 'deletePost', 'updateRoom', 'deleteRoom']);

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

const randomHex = (bytes) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

const randomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join('');

const normCode = (c) => String(c || '').trim().toUpperCase();

function cleanLine(v, max) {
  return String(typeof v === 'string' ? v : '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanMultiline(v, max) {
  return String(typeof v === 'string' ? v : '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new ApiError(400, 'Não foi possível ler a imagem.'));
    fr.readAsDataURL(blob);
  });
}

function dataUrlToObjectUrl(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const mime = head.slice(5).split(';')[0];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

/* ---------- Identidade do professor (assinatura digital) ----------
 * Cada sala tem um par de chaves ECDSA criado no aparelho do professor.
 * A chave privada nunca sai do aparelho. Ao conectar, o aluno manda um
 * desafio aleatório e o professor assina; o aluno confere a assinatura e a
 * "impressão digital" da chave pública: a do link de convite (#k=...) ou a
 * que ele guardou na primeira conexão. Assim ninguém consegue se passar pela
 * sala do professor, mesmo sabendo o código.
 */
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const PINS_KEY = 'classportal.p2p.hosts';
const FP_RE = /^[A-Za-z0-9_-]{22}$/;
const enc = new TextEncoder();

const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (str) => {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function fingerprint(pubB64u) {
  const hash = await crypto.subtle.digest('SHA-256', unb64u(pubB64u));
  return b64u(hash.slice(0, 16));
}

async function newHostKey() {
  const pair = await crypto.subtle.generateKey(ECDSA, false, ['sign', 'verify']);
  const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, pub, fp: await fingerprint(pub) };
}

const challengeText = (code, nonce) => enc.encode(`classportal-host|${code}|${nonce}`);

export const pins = {
  all() {
    try {
      return JSON.parse(localStorage.getItem(PINS_KEY)) || {};
    } catch {
      return {};
    }
  },
  get(code) {
    return this.all()[normCode(code)] || null;
  },
  set(code, fp) {
    if (!FP_RE.test(fp)) return;
    const all = this.all();
    all[normCode(code)] = fp;
    localStorage.setItem(PINS_KEY, JSON.stringify(all));
  },
};

const SPOOF_MSG =
  'Cuidado: o aparelho que respondeu não é o do professor desta sala. Não publique nada e avise o professor.';

let peerLib;
function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (!peerLib) {
    peerLib = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PEER_SRC;
      s.onload = () => (window.Peer ? resolve(window.Peer) : reject(new Error('PeerJS não carregou')));
      s.onerror = () => {
        peerLib = null;
        reject(new ApiError(0, 'Não foi possível carregar a conexão. Confira a internet.'));
      };
      document.head.append(s);
    });
  }
  return peerLib;
}

/* ------------------------------------------------------------------ */
/* Armazenamento do professor (IndexedDB)                              */
/* ------------------------------------------------------------------ */

const store = (() => {
  let dbp;
  const open = () => {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open('classportal-p2p', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          db.createObjectStore('rooms', { keyPath: 'code' });
          db.createObjectStore('images');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new ApiError(500, 'O navegador não permitiu guardar dados. Saia do modo anônimo e tente de novo.'));
      });
    }
    return dbp;
  };
  const tx = async (names, mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(names, mode);
      let result;
      Promise.resolve(fn(t)).then((r) => (result = r), reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(new ApiError(507, 'Não foi possível salvar. O espaço do navegador pode ter acabado.'));
      t.onabort = t.onerror;
    });
  };
  const req = (r) => new Promise((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))));
  return {
    getRoom: (code) => tx(['rooms'], 'readonly', (t) => req(t.objectStore('rooms').get(code))),
    putRoom: (room) => tx(['rooms'], 'readwrite', (t) => t.objectStore('rooms').put(room)),
    deleteRoom: (code) =>
      tx(['rooms', 'images'], 'readwrite', (t) => {
        t.objectStore('rooms').delete(code);
        t.objectStore('images').delete(IDBKeyRange.bound(`${code}/`, `${code}/\uffff`));
      }),
    getImage: (code, id) => tx(['images'], 'readonly', (t) => req(t.objectStore('images').get(`${code}/${id}`))),
    putImage: (code, id, data) => tx(['images'], 'readwrite', (t) => t.objectStore('images').put(data, `${code}/${id}`)),
    deleteImage: (code, id) => tx(['images'], 'readwrite', (t) => t.objectStore('images').delete(`${code}/${id}`)),
  };
})();

// Uma operação de cada vez, para duas publicações simultâneas não se perderem.
let queue = Promise.resolve();
const serial = (fn) => {
  const next = queue.catch(() => {}).then(fn);
  queue = next;
  return next;
};

// Avisa outras abas deste aparelho que algo mudou.
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('classportal-p2p') : null;
const localListeners = new Set();
function notifyLocal(code) {
  localListeners.forEach((fn) => fn(code));
  if (channel) channel.postMessage({ code });
}
if (channel) channel.onmessage = (e) => localListeners.forEach((fn) => fn(e.data && e.data.code));

/* ------------------------------------------------------------------ */
/* Regras da sala (as mesmas do servidor Node)                         */
/* ------------------------------------------------------------------ */

const pub = (r) => ({
  code: r.code,
  name: r.name,
  teacherName: r.teacherName,
  locked: r.locked,
  createdAt: r.createdAt,
  fp: r.hostKey ? r.hostKey.fp : undefined,
});

const pubPost = (p, viewer) => ({
  id: p.id,
  text: p.text,
  imageId: p.imageId || null,
  authorId: p.authorId,
  authorName: p.authorName,
  role: p.role,
  createdAt: p.createdAt,
  canDelete: viewer.role === 'teacher' || viewer.id === p.authorId,
});

function auth(room, token) {
  if (typeof token === 'string' && token.length < 200) {
    if (token === room.teacherToken) return { role: 'teacher', id: 'teacher', name: room.teacherName };
    if (token.startsWith('S.')) {
      const [, id] = token.split('.');
      const s = Object.prototype.hasOwnProperty.call(room.students, id) ? room.students[id] : null;
      if (s && s.token === token) return { role: 'student', id, name: s.name };
    }
  }
  throw new ApiError(401, 'Acesso não autorizado a esta sala. Entre de novo com o código.');
}

async function roomOrThrow(code) {
  const room = await store.getRoom(normCode(code));
  if (!room) throw new ApiError(404, 'Sala não encontrada.');
  return room;
}

const ops = {
  async getRoom({ code }) {
    return { room: pub(await roomOrThrow(code)) };
  },

  join: ({ code, name }) =>
    serial(async () => {
      const room = await roomOrThrow(code);
      const clean = cleanLine(name, 60);
      if (!clean) throw new ApiError(400, 'Informe seu nome.');
      if (Object.keys(room.students).length >= MAX_STUDENTS) throw new ApiError(409, 'Esta sala atingiu o limite de participantes.');
      const id = randomHex(8);
      const token = `S.${id}.${randomHex(24)}`;
      room.students[id] = { name: clean, token, joinedAt: new Date().toISOString() };
      room.rev += 1;
      await store.putRoom(room);
      return { room: pub(room), token, me: { role: 'student', id, name: clean } };
    }),

  async listPosts({ code, token, since }) {
    const room = await roomOrThrow(code);
    const viewer = auth(room, token);
    if (Number(since) === room.rev) return { rev: room.rev, changed: false };
    return {
      rev: room.rev,
      changed: true,
      room: pub(room),
      me: viewer,
      students: viewer.role === 'teacher' ? Object.keys(room.students).length : undefined,
      posts: room.posts.map((p) => pubPost(p, viewer)),
    };
  },

  async image({ code, token, id }) {
    const room = await roomOrThrow(code);
    auth(room, token);
    if (typeof id !== 'string' || !room.posts.some((p) => p.imageId === id)) throw new ApiError(404, 'Imagem não encontrada.');
    const data = await store.getImage(room.code, id);
    if (!data) throw new ApiError(404, 'Imagem não encontrada.');
    return { data };
  },

  createPost: ({ code, token, text, image }) =>
    serial(async () => {
      const room = await roomOrThrow(code);
      const viewer = auth(room, token);
      const clean = cleanMultiline(text, MAX_TEXT);
      let imageData = null;
      if (image !== null && image !== undefined) {
        if (typeof image !== 'string' || image.length > MAX_IMAGE_CHARS || !IMAGE_RE.test(image)) {
          throw new ApiError(415, 'Imagem não aceita. Use PNG, JPG, GIF ou WEBP de até 3 MB.');
        }
        imageData = image;
      }
      if (!clean && !imageData) throw new ApiError(400, 'Escreva um texto ou anexe uma imagem.');
      if (room.locked && viewer.role !== 'teacher') throw new ApiError(423, 'O professor pausou as publicações nesta sala.');
      if (room.posts.length >= MAX_POSTS) throw new ApiError(409, 'A sala atingiu o limite de publicações.');
      const post = {
        id: crypto.randomUUID ? crypto.randomUUID() : randomHex(16),
        text: clean,
        imageId: imageData ? randomHex(16) : null,
        authorId: viewer.id,
        authorName: viewer.name,
        role: viewer.role,
        createdAt: new Date().toISOString(),
      };
      if (imageData) await store.putImage(room.code, post.imageId, imageData);
      room.posts.push(post);
      room.rev += 1;
      await store.putRoom(room);
      return { post: pubPost(post, viewer) };
    }),

  deletePost: ({ code, token, postId }) =>
    serial(async () => {
      const room = await roomOrThrow(code);
      const viewer = auth(room, token);
      const idx = room.posts.findIndex((p) => p.id === postId);
      if (idx === -1) throw new ApiError(404, 'Publicação não encontrada.');
      if (viewer.role !== 'teacher' && room.posts[idx].authorId !== viewer.id) {
        throw new ApiError(403, 'Você só pode apagar suas próprias publicações.');
      }
      const [post] = room.posts.splice(idx, 1);
      room.rev += 1;
      await store.putRoom(room);
      if (post.imageId) await store.deleteImage(room.code, post.imageId);
      return { ok: true };
    }),

  updateRoom: ({ code, token, patch }) =>
    serial(async () => {
      const room = await roomOrThrow(code);
      if (auth(room, token).role !== 'teacher') throw new ApiError(403, 'Só o professor da sala pode fazer isso.');
      if (patch && typeof patch.locked === 'boolean') room.locked = patch.locked;
      if (patch && typeof patch.name === 'string') {
        const name = cleanLine(patch.name, 80);
        if (!name) throw new ApiError(400, 'O nome da sala não pode ficar vazio.');
        room.name = name;
      }
      room.rev += 1;
      await store.putRoom(room);
      return { room: pub(room) };
    }),

  deleteRoom: ({ code, token }) =>
    serial(async () => {
      const room = await roomOrThrow(code);
      if (auth(room, token).role !== 'teacher') throw new ApiError(403, 'Só o professor da sala pode fazer isso.');
      await store.deleteRoom(room.code);
      return { ok: true };
    }),
};

/* ------------------------------------------------------------------ */
/* Professor: abre a sala para os alunos                               */
/* ------------------------------------------------------------------ */

const hosts = new Map();

class Host {
  constructor(code) {
    this.code = code;
    this.conns = new Set();
    this.status = 'connecting';
    this.listeners = new Set();
    this.closed = false;
  }

  setStatus(s) {
    this.status = s;
    this.listeners.forEach((fn) => fn(s, this.conns.size));
  }

  async start() {
    // Salas antigas sem chave ganham uma agora.
    await serial(async () => {
      const room = await store.getRoom(this.code);
      if (room && !room.hostKey) {
        room.hostKey = await newHostKey();
        await store.putRoom(room);
      }
    });
    const Peer = await loadPeer();
    this.peer = new Peer(NS + this.code, PEER_OPTIONS);
    this.peer.on('open', () => this.setStatus('online'));
    this.peer.on('connection', (conn) => this.accept(conn));
    this.peer.on('disconnected', () => {
      if (this.closed) return;
      this.setStatus('connecting');
      setTimeout(() => !this.closed && this.peer && !this.peer.destroyed && this.peer.reconnect(), 2000);
    });
    this.peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        this.setStatus('duplicate');
        this.peer.destroy();
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
        this.setStatus('connecting');
      }
    });
    // Evita que a tela do celular do professor apague durante a aula.
    try {
      if (navigator.wakeLock) {
        this.wake = await navigator.wakeLock.request('screen');
        document.addEventListener('visibilitychange', this.onVisible = async () => {
          if (document.visibilityState === 'visible' && !this.closed) {
            try {
              this.wake = await navigator.wakeLock.request('screen');
            } catch {
              /* sem bloqueio de tela */
            }
          }
        });
      }
    } catch {
      /* sem bloqueio de tela */
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async hello(conn, nonce) {
    if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)) return;
    const room = await store.getRoom(this.code);
    if (!room || !room.hostKey) return;
    const sig = await crypto.subtle.sign(SIGN, room.hostKey.privateKey, challengeText(this.code, nonce));
    conn.send({ type: 'hello', pub: room.hostKey.pub, sig: b64u(sig) });
  }

  accept(conn) {
    if (this.conns.size >= MAX_CONNS) {
      conn.on('open', () => conn.close());
      return;
    }
    const bucket = { start: Date.now(), count: 0, posts: [], joins: 0 };
    conn.on('open', () => {
      this.conns.add(conn);
      this.setStatus(this.status);
    });
    conn.on('close', () => {
      this.conns.delete(conn);
      this.setStatus(this.status);
    });
    conn.on('error', () => conn.close());
    conn.on('data', async (msg) => {
      if (msg && msg.type === 'hello') {
        this.hello(conn, msg.nonce).catch(() => {});
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.op !== 'string' || !Object.prototype.hasOwnProperty.call(ops, msg.op)) return;
      const now = Date.now();
      if (now - bucket.start > 10_000) {
        bucket.start = now;
        bucket.count = 0;
      }
      bucket.count += 1;
      if (msg.op === 'createPost') {
        bucket.posts = bucket.posts.filter((t) => now - t < 60_000);
        bucket.posts.push(now);
      }
      const reply = { id: msg.id };
      try {
        if (bucket.count > 60) throw new ApiError(429, 'Muitas requisições. Aguarde um pouco.');
        if (bucket.posts.length > 20) throw new ApiError(429, 'Você está publicando rápido demais. Aguarde um pouco.');
        if (msg.op === 'join' && ++bucket.joins > 5) throw new ApiError(429, 'Muitas entradas pelo mesmo aparelho. Recarregue a página.');
        const args = { ...(msg.args || {}), code: this.code, token: msg.token };
        reply.ok = true;
        reply.result = await ops[msg.op](args);
        if (MUTATING.has(msg.op)) this.changed();
      } catch (err) {
        reply.ok = false;
        reply.status = err.status || 500;
        reply.message = err.status ? err.message : 'Erro na sala do professor.';
      }
      try {
        conn.send(reply);
      } catch {
        /* conexão caiu */
      }
    });
  }

  changed() {
    for (const c of this.conns) {
      try {
        c.send({ type: 'changed' });
      } catch {
        /* ignora */
      }
    }
    notifyLocal(this.code);
  }

  stop() {
    this.closed = true;
    if (this.onVisible) document.removeEventListener('visibilitychange', this.onVisible);
    if (this.wake) this.wake.release().catch(() => {});
    if (this.peer) this.peer.destroy();
    hosts.delete(this.code);
  }
}

/* ------------------------------------------------------------------ */
/* Aluno: conecta ao aparelho do professor                             */
/* ------------------------------------------------------------------ */

const OFFLINE_MSG = 'O professor não está com a sala aberta agora. Peça para ele abrir a sala no aparelho dele e tente de novo.';
const BLOCKED_MSG =
  'A sala foi encontrada, mas a rede não deixou o seu aparelho se conectar ao do professor. Tente outra rede, como os dados móveis do celular.';
const clients = new Map();

class Client {
  constructor(code) {
    this.code = code;
    this.pending = new Map();
    this.seq = 0;
    this.listeners = new Set();
    this.statusListeners = new Set();
    this.status = 'idle';
  }

  setStatus(s) {
    this.status = s;
    this.statusListeners.forEach((fn) => fn(s, pins.get(this.code)));
  }

  async connect() {
    if (this.status === 'spoof') throw new ApiError(403, SPOOF_MSG);
    if (this.conn && this.conn.open) return this.conn;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const Peer = await loadPeer();
      if (!this.peer || this.peer.destroyed) {
        this.peer = new Peer(PEER_OPTIONS);
        await new Promise((resolve, reject) => {
          const t = setTimeout(
            () => reject(new ApiError(0, 'Não foi possível acessar o serviço de conexão. Confira a internet e tente de novo.')),
            15_000
          );
          this.peer.once('open', () => {
            clearTimeout(t);
            resolve();
          });
          this.peer.once('error', (err) => {
            clearTimeout(t);
            reject(new ApiError(0, `Sem conexão (${err.type}). Confira a internet e tente de novo.`));
          });
        });
        this.peer.on('error', (err) => {
          if (err.type === 'peer-unavailable') this.fail(new ApiError(503, OFFLINE_MSG));
        });
        this.peer.on('disconnected', () => !this.peer.destroyed && this.peer.reconnect());
      }
      this.setStatus('connecting');
      const conn = this.peer.connect(NS + this.code, { reliable: true });
      await new Promise((resolve, reject) => {
        // Se o professor não existe, o PeerJS avisa logo (peer-unavailable).
        // Se o tempo acaba, a sala existe mas a rede bloqueou a conexão.
        const t = setTimeout(() => {
          conn.close();
          reject(new ApiError(503, BLOCKED_MSG));
        }, 20_000);
        this.onFail = (err) => {
          clearTimeout(t);
          reject(err);
        };
        conn.on('open', () => {
          clearTimeout(t);
          resolve();
        });
      });
      await this.verify(conn);
      conn.on('data', (msg) => this.receive(msg));
      conn.on('close', () => {
        if (this.conn === conn) this.conn = null;
        this.fail(new ApiError(503, 'A conexão com o professor caiu. Tentando de novo...'));
        this.setStatus('offline');
      });
      this.conn = conn;
      this.setStatus('online');
      return conn;
    })();
    try {
      return await this.connecting;
    } catch (err) {
      if (this.status !== 'spoof') this.setStatus('offline');
      throw err;
    } finally {
      this.connecting = null;
      this.onFail = null;
    }
  }

  /** Confere que quem respondeu é mesmo o aparelho do professor desta sala. */
  async verify(conn) {
    const nonce = randomHex(16);
    const hello = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new ApiError(504, 'O aparelho do professor não respondeu. Tente de novo.')), 15_000);
      const onData = (msg) => {
        if (msg && msg.type === 'hello') {
          clearTimeout(t);
          conn.off('data', onData);
          resolve(msg);
        }
      };
      conn.on('data', onData);
      conn.send({ type: 'hello', nonce });
    });
    let ok = false;
    let fp = null;
    try {
      if (typeof hello.pub === 'string' && typeof hello.sig === 'string' && hello.pub.length < 200 && hello.sig.length < 200) {
        const key = await crypto.subtle.importKey('raw', unb64u(hello.pub), ECDSA, false, ['verify']);
        ok = await crypto.subtle.verify(SIGN, key, unb64u(hello.sig), challengeText(this.code, nonce));
        fp = await fingerprint(hello.pub);
      }
    } catch {
      ok = false;
    }
    const pinned = pins.get(this.code);
    if (!ok || (pinned && pinned !== fp)) {
      conn.close();
      this.setStatus('spoof');
      throw new ApiError(403, SPOOF_MSG);
    }
    if (!pinned) pins.set(this.code, fp); // primeira conexão: guarda a identidade
  }

  fail(err) {
    if (this.onFail) this.onFail(err);
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  receive(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'changed') {
      this.listeners.forEach((fn) => fn());
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new ApiError(msg.status || 500, msg.message || 'Erro na sala do professor.'));
  }

  async request(op, args, token, timeoutMs = 20_000) {
    const conn = await this.connect();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ApiError(504, 'O professor demorou para responder. Tente de novo.'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        conn.send({ id, op, args, token });
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new ApiError(503, OFFLINE_MSG));
      }
    });
  }
}

function client(code) {
  const c = normCode(code);
  if (!clients.has(c)) clients.set(c, new Client(c));
  return clients.get(c);
}

/* ------------------------------------------------------------------ */
/* Interface usada pelas páginas (igual à dos outros modos)            */
/* ------------------------------------------------------------------ */

export function createP2PApi({ forceRemote = false } = {}) {
  const imageCache = new Map(); // "CODE/id" -> URL de objeto

  // A sala está neste aparelho? (só no aparelho do professor)
  const isLocal = async (code) => !forceRemote && !!(await store.getRoom(normCode(code)));

  async function call(op, code, args, token) {
    if (await isLocal(code)) {
      const result = await ops[op]({ ...args, code: normCode(code), token });
      if (MUTATING.has(op)) {
        const h = hosts.get(normCode(code));
        if (h) h.changed();
        else notifyLocal(normCode(code));
      }
      return result;
    }
    const timeout = op === 'createPost' || op === 'image' ? 60_000 : 20_000;
    return client(code).request(op, args, token, timeout);
  }

  async function withImages(code, token, res) {
    if (!res.changed) return res;
    const c = normCode(code);
    for (const p of res.posts) {
      p.imageUrl = null;
      if (!p.imageId) continue;
      const key = `${c}/${p.imageId}`;
      if (!imageCache.has(key)) {
        try {
          const { data } = await call('image', c, { id: p.imageId }, token);
          if (typeof data !== 'string' || !IMAGE_RE.test(data)) continue;
          imageCache.set(key, dataUrlToObjectUrl(data));
        } catch {
          continue;
        }
      }
      p.imageUrl = imageCache.get(key);
    }
    return res;
  }

  return {
    mode: 'p2p',
    async createRoom(name, teacherName) {
      const clean = cleanLine(name, 80);
      if (!clean) throw new ApiError(400, 'Informe o nome da sala.');
      return serial(async () => {
        let code;
        do code = randomCode();
        while (await store.getRoom(code));
        const room = {
          code,
          name: clean,
          teacherName: cleanLine(teacherName, 60) || 'Professor(a)',
          createdAt: new Date().toISOString(),
          locked: false,
          rev: 1,
          teacherToken: `T.${randomHex(32)}`,
          hostKey: await newHostKey(),
          students: {},
          posts: [],
        };
        await store.putRoom(room);
        return { room: pub(room), token: room.teacherToken };
      });
    },
    getRoom: (code) => call('getRoom', code, {}),
    join: (code, name) => call('join', code, { name }),
    listPosts: async (code, token, since) => withImages(code, token, await call('listPosts', code, { since }, token)),
    async createPost(code, token, { text, image }) {
      const data = image ? await blobToDataUrl(image) : null;
      return call('createPost', code, { text, image: data }, token);
    },
    deletePost: (code, token, postId) => call('deletePost', code, { postId }, token),
    updateRoom: (code, token, patch) => call('updateRoom', code, { patch }, token),
    async deleteRoom(code, token) {
      const res = await call('deleteRoom', code, {}, token);
      const h = hosts.get(normCode(code));
      if (h) h.stop();
      return res;
    },
    mediaUrl: (url) => url,
    subscribe(fn, code) {
      const c = code ? normCode(code) : null;
      const local = (changed) => (!c || !changed || changed === c) && fn();
      localListeners.add(local);
      let cl;
      if (c) {
        cl = client(c);
        cl.listeners.add(fn);
      }
      return () => {
        localListeners.delete(local);
        if (cl) cl.listeners.delete(fn);
      };
    },
    /** Professor: deixa a sala aberta para os alunos enquanto a página estiver aberta. */
    async host(code, onStatus) {
      const c = normCode(code);
      if (forceRemote || !(await store.getRoom(c))) return null;
      let h = hosts.get(c);
      if (!h) {
        h = new Host(c);
        hosts.set(c, h);
        h.start().catch(() => h.setStatus('error'));
      }
      if (onStatus) {
        h.listeners.add(onStatus);
        onStatus(h.status, h.conns.size);
      }
      window.addEventListener('pagehide', () => h.stop(), { once: true });
      return h;
    },
    /** Aluno: acompanha a conexão com o professor. */
    watchConnection(code, onStatus) {
      const cl = client(code);
      cl.statusListeners.add(onStatus);
      onStatus(cl.status, pins.get(code));
      return () => cl.statusListeners.delete(onStatus);
    },
  };
}

// Só para testes automáticos.
export const _internals = { Host, Client, store, newHostKey, fingerprint };
