'use strict';

/*
 * Armazenamento em arquivos JSON (um arquivo por sala) com gravação atômica
 * e fila por sala, para que duas requisições simultâneas não se sobrescrevam.
 * Pensado para um único processo Node. Para vários processos/servidores,
 * troque este módulo por um banco (SQLite, Postgres, Firestore...).
 */

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem 0/O, 1/I/L
const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;
const FILE_RE = /^[a-f0-9]{32}\.(png|jpg|gif|webp)$/;

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function randomCode() {
  let out = '';
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return out;
}

function normalizeCode(code) {
  const c = String(code || '').trim().toUpperCase();
  return CODE_RE.test(c) ? c : null;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class Store {
  constructor(dataDir) {
    this.roomsDir = path.join(dataDir, 'rooms');
    this.uploadsDir = path.join(dataDir, 'uploads');
    this.cache = new Map();
    this.queues = new Map();
  }

  async init() {
    await fs.mkdir(this.roomsDir, { recursive: true });
    await fs.mkdir(this.uploadsDir, { recursive: true });
  }

  roomPath(code) {
    return path.join(this.roomsDir, `${code}.json`);
  }

  imagePath(code, file) {
    if (!normalizeCode(code) || !FILE_RE.test(file)) return null;
    return path.join(this.uploadsDir, code, file);
  }

  async load(code) {
    if (this.cache.has(code)) return this.cache.get(code);
    try {
      const raw = await fs.readFile(this.roomPath(code), 'utf8');
      const room = JSON.parse(raw);
      this.cache.set(code, room);
      return room;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async save(room) {
    room.updatedAt = new Date().toISOString();
    const file = this.roomPath(room.code);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(room), 'utf8');
    await fs.rename(tmp, file);
    this.cache.set(room.code, room);
  }

  /** Executa fn com exclusividade sobre a sala `code`. */
  withRoom(code, fn) {
    const prev = this.queues.get(code) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      const room = await this.load(code);
      if (!room) throw new HttpError(404, 'Sala não encontrada.');
      const result = await fn(room);
      await this.save(room);
      return result;
    });
    this.queues.set(code, next);
    next.finally(() => {
      if (this.queues.get(code) === next) this.queues.delete(code);
    }).catch(() => {});
    return next;
  }

  async createRoom({ name, teacherName }) {
    let code;
    for (let i = 0; i < 20; i++) {
      const candidate = randomCode();
      if (!(await this.load(candidate))) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new HttpError(503, 'Não foi possível gerar um código livre. Tente de novo.');
    const teacherKey = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const room = {
      version: 2,
      code,
      name,
      teacherName,
      createdAt: now,
      updatedAt: now,
      locked: false,
      rev: 1,
      teacherKeyHash: sha256(teacherKey),
      students: {},
      posts: [],
    };
    await this.save(room);
    return { room, teacherKey };
  }

  /**
   * Lê o token "T.<chave>" (professor) ou "S.<id>.<segredo>" (aluno).
   * Retorna { role, id, name } ou null.
   */
  authenticate(room, token) {
    if (!room || typeof token !== 'string' || token.length > 200) return null;
    if (token.startsWith('T.')) {
      if (safeEqualHex(sha256(token.slice(2)), room.teacherKeyHash)) {
        return { role: 'teacher', id: 'teacher', name: room.teacherName };
      }
      return null;
    }
    if (token.startsWith('S.')) {
      const [, id, secret] = token.split('.');
      const student = id && Object.prototype.hasOwnProperty.call(room.students, id) ? room.students[id] : null;
      if (student && secret && safeEqualHex(sha256(secret), student.tokenHash)) {
        return { role: 'student', id, name: student.name };
      }
    }
    return null;
  }

  async deleteRoom(code) {
    const prev = this.queues.get(code) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      this.cache.delete(code);
      await fs.rm(this.roomPath(code), { force: true });
      await fs.rm(path.join(this.uploadsDir, code), { recursive: true, force: true });
    });
    this.queues.set(code, next);
    return next;
  }

  async saveImage(code, buffer, ext) {
    const dir = path.join(this.uploadsDir, code);
    await fs.mkdir(dir, { recursive: true });
    const file = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(dir, file), buffer);
    return file;
  }

  async removeImage(code, file) {
    const p = this.imagePath(code, file);
    if (p) await fs.rm(p, { force: true });
  }
}

module.exports = { Store, HttpError, normalizeCode, sha256 };
