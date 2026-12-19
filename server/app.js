'use strict';

const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const crypto = require('crypto');
const { Store, HttpError, normalizeCode, sha256 } = require('./store');

const IMAGE_TYPES = [
  { ext: 'png', mime: 'image/png', test: (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', mime: 'image/gif', test: (b) => b.length > 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')) },
  { ext: 'webp', mime: 'image/webp', test: (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];
const MIME_BY_EXT = Object.fromEntries(IMAGE_TYPES.map((t) => [t.ext, t.mime]));

function detectImage(buffer) {
  return IMAGE_TYPES.find((t) => t.test(buffer)) || null;
}

/** Limpa texto vindo do usuário: tira caracteres de controle e corta no limite. */
function cleanText(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string') return '';
  let s = value.replace(/\r\n?/g, '\n');
  s = multiline
    ? s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    : s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.trim();
  if (!multiline) s = s.replace(/\s+/g, ' ');
  return s.slice(0, max);
}

function publicRoom(room) {
  return {
    code: room.code,
    name: room.name,
    teacherName: room.teacherName,
    locked: room.locked,
    createdAt: room.createdAt,
  };
}

function publicPost(room, post, viewer) {
  return {
    id: post.id,
    text: post.text,
    imageUrl: post.image ? `/media/${room.code}/${post.image}` : null,
    authorId: post.authorId,
    authorName: post.authorName,
    role: post.role,
    createdAt: post.createdAt,
    canDelete: viewer.role === 'teacher' || viewer.id === post.authorId,
  };
}

function createApp(config) {
  const store = new Store(config.dataDir);
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'https://fonts.gstatic.com'],
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'"],
          'object-src': ["'none'"],
          // Desligado para funcionar em rede local sem HTTPS (ex: http://192.168.0.10:3000).
          'upgrade-insecure-requests': null,
        },
      },
      crossOriginResourcePolicy: { policy: config.corsOrigins.length ? 'cross-origin' : 'same-origin' },
    })
  );
  app.use(compression());

  // CORS opcional: só para quando o site estiver num domínio e a API em outro.
  if (config.corsOrigins.length) {
    app.use('/api', (req, res, next) => {
      const origin = req.headers.origin;
      if (origin && config.corsOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '600');
      }
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  const limiter = (limit, windowMs, message) =>
    rateLimit({
      windowMs,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: message },
    });

  app.use('/api', limiter(config.rateLimits.general, 60_000, 'Muitas requisições. Aguarde um pouco.'));
  app.use('/api', express.json({ limit: '20kb' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxImageBytes, files: 1, fields: 5, fieldSize: 16 * 1024 },
  });

  // Middleware: carrega a sala pelo código da URL.
  async function loadRoom(req, res, next) {
    const code = normalizeCode(req.params.code);
    if (!code) throw new HttpError(404, 'Sala não encontrada.');
    const room = await store.load(code);
    if (!room) throw new HttpError(404, 'Sala não encontrada.');
    req.room = room;
    req.code = code;
    next();
  }

  function requireAuth(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const viewer = store.authenticate(req.room, token);
    if (!viewer) throw new HttpError(401, 'Acesso não autorizado a esta sala. Entre de novo com o código.');
    req.viewer = viewer;
    next();
  }

  function requireTeacher(req, res, next) {
    if (!req.viewer || req.viewer.role !== 'teacher') throw new HttpError(403, 'Só o professor da sala pode fazer isso.');
    next();
  }

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, version: 2 });
  });

  app.post('/api/rooms', limiter(config.rateLimits.createRoom, 3_600_000, 'Limite de salas criadas atingido. Tente mais tarde.'), async (req, res) => {
    const name = cleanText(req.body && req.body.name, 80);
    const teacherName = cleanText(req.body && req.body.teacherName, 60) || 'Professor(a)';
    if (!name) throw new HttpError(400, 'Informe o nome da sala.');
    const { room, teacherKey } = await store.createRoom({ name, teacherName });
    res.status(201).json({ room: publicRoom(room), token: `T.${teacherKey}` });
  });

  app.get('/api/rooms/:code', loadRoom, (req, res) => {
    res.json({ room: publicRoom(req.room) });
  });

  app.post('/api/rooms/:code/join', limiter(config.rateLimits.join, 60_000, 'Muitas tentativas de entrar. Aguarde um pouco.'), loadRoom, async (req, res) => {
    const name = cleanText(req.body && req.body.name, 60);
    if (!name) throw new HttpError(400, 'Informe seu nome.');
    const id = crypto.randomBytes(8).toString('hex');
    const secret = crypto.randomBytes(24).toString('hex');
    const room = await store.withRoom(req.code, (r) => {
      if (Object.keys(r.students).length >= config.maxStudentsPerRoom) {
        throw new HttpError(409, 'Esta sala atingiu o limite de participantes.');
      }
      r.students[id] = { name, tokenHash: sha256(secret), joinedAt: new Date().toISOString() };
      return r;
    });
    res.status(201).json({ room: publicRoom(room), token: `S.${id}.${secret}`, me: { role: 'student', id, name } });
  });

  app.get('/api/rooms/:code/posts', loadRoom, requireAuth, (req, res) => {
    const room = req.room;
    res.setHeader('Cache-Control', 'no-store');
    const since = Number.parseInt(req.query.since, 10);
    if (since === room.rev) return res.json({ rev: room.rev, changed: false });
    res.json({
      rev: room.rev,
      changed: true,
      room: publicRoom(room),
      me: req.viewer,
      students: req.viewer.role === 'teacher' ? Object.keys(room.students).length : undefined,
      posts: room.posts.map((p) => publicPost(room, p, req.viewer)),
    });
  });

  app.post(
    '/api/rooms/:code/posts',
    limiter(config.rateLimits.post, 60_000, 'Você está publicando rápido demais. Aguarde um pouco.'),
    loadRoom,
    requireAuth,
    upload.single('image'),
    async (req, res) => {
      const text = cleanText(req.body && req.body.text, config.maxTextLength, { multiline: true });
      let image = null;
      if (req.file) {
        image = detectImage(req.file.buffer);
        if (!image) throw new HttpError(415, 'Formato de imagem não aceito. Use PNG, JPG, GIF ou WEBP.');
      }
      if (!text && !image) throw new HttpError(400, 'Escreva um texto ou anexe uma imagem.');
      if (req.viewer.role !== 'teacher' && req.room.locked) {
        throw new HttpError(423, 'O professor pausou as publicações nesta sala.');
      }

      const file = image ? await store.saveImage(req.code, req.file.buffer, image.ext) : null;
      try {
        const post = await store.withRoom(req.code, (room) => {
          if (req.viewer.role !== 'teacher' && room.locked) {
            throw new HttpError(423, 'O professor pausou as publicações nesta sala.');
          }
          if (room.posts.length >= config.maxPostsPerRoom) {
            throw new HttpError(409, 'A sala atingiu o limite de publicações. Peça ao professor para apagar algumas.');
          }
          const p = {
            id: crypto.randomUUID(),
            text,
            image: file,
            authorId: req.viewer.id,
            authorName: req.viewer.name,
            role: req.viewer.role,
            createdAt: new Date().toISOString(),
          };
          room.posts.push(p);
          room.rev += 1;
          return p;
        });
        res.status(201).json({ post: publicPost(req.room, post, req.viewer) });
      } catch (err) {
        if (file) await store.removeImage(req.code, file);
        throw err;
      }
    }
  );

  app.delete('/api/rooms/:code/posts/:postId', loadRoom, requireAuth, async (req, res) => {
    const removed = await store.withRoom(req.code, (room) => {
      const idx = room.posts.findIndex((p) => p.id === req.params.postId);
      if (idx === -1) throw new HttpError(404, 'Publicação não encontrada.');
      const post = room.posts[idx];
      if (req.viewer.role !== 'teacher' && post.authorId !== req.viewer.id) {
        throw new HttpError(403, 'Você só pode apagar suas próprias publicações.');
      }
      room.posts.splice(idx, 1);
      room.rev += 1;
      return post;
    });
    if (removed.image) await store.removeImage(req.code, removed.image);
    res.json({ ok: true });
  });

  app.patch('/api/rooms/:code', loadRoom, requireAuth, requireTeacher, async (req, res) => {
    const body = req.body || {};
    const room = await store.withRoom(req.code, (r) => {
      if (typeof body.locked === 'boolean') r.locked = body.locked;
      if (typeof body.name === 'string') {
        const name = cleanText(body.name, 80);
        if (!name) throw new HttpError(400, 'O nome da sala não pode ficar vazio.');
        r.name = name;
      }
      r.rev += 1;
      return r;
    });
    res.json({ room: publicRoom(room) });
  });

  app.delete('/api/rooms/:code', loadRoom, requireAuth, requireTeacher, async (req, res) => {
    await store.deleteRoom(req.code);
    res.json({ ok: true });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Rota não encontrada.' });
  });

  // Imagens das publicações. Os nomes são aleatórios (128 bits), então só quem
  // está na sala conhece o endereço.
  app.get('/media/:code/:file', async (req, res, next) => {
    const p = store.imagePath(normalizeCode(req.params.code), req.params.file);
    if (!p) return res.sendStatus(404);
    const ext = req.params.file.split('.').pop();
    res.sendFile(
      p,
      {
        headers: {
          'Content-Type': MIME_BY_EXT[ext],
          'Cache-Control': 'private, max-age=31536000, immutable',
          'Content-Disposition': 'inline',
        },
      },
      (err) => {
        if (err && !res.headersSent) res.sendStatus(err.status === 404 || err.code === 'ENOENT' ? 404 : 500);
        else if (err) next(err);
      }
    );
  });

  app.use(
    express.static(config.publicDir, {
      index: 'index.html',
      maxAge: '1h',
      setHeaders(res, filePath) {
        if (filePath.endsWith('.html') || filePath.endsWith('config.js')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        const mb = Math.round(config.maxImageBytes / 1024 / 1024);
        return res.status(413).json({ error: `A imagem passa do limite de ${mb} MB.` });
      }
      return res.status(400).json({ error: 'Envio inválido.' });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Dados grandes demais.' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido.' });
    console.error(err);
    res.status(500).json({ error: 'Erro interno. Tente de novo.' });
  });

  return { app, store };
}

module.exports = { createApp, detectImage, cleanText };
