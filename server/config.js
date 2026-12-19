'use strict';

const path = require('path');

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Variável ${name} inválida: ${raw}`);
  }
  return n;
}

function trustProxy() {
  const raw = (process.env.TRUST_PROXY || '').trim();
  if (raw === '' || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  const n = Number.parseInt(raw, 10);
  if (String(n) === raw) return n; // número de proxies na frente do app
  return raw; // lista de IPs/sub-redes, ex: "loopback, 10.0.0.0/8"
}

function list(name) {
  return (process.env[name] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const rootDir = path.resolve(__dirname, '..');

const config = {
  env: process.env.NODE_ENV || 'production',
  port: int('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  dataDir: path.resolve(rootDir, process.env.DATA_DIR || 'data'),
  publicDir: path.join(rootDir, 'public'),
  trustProxy: trustProxy(),
  corsOrigins: list('CORS_ORIGINS'),
  maxImageBytes: int('MAX_IMAGE_MB', 3) * 1024 * 1024,
  maxPostsPerRoom: int('MAX_POSTS_PER_ROOM', 2000),
  maxStudentsPerRoom: int('MAX_STUDENTS_PER_ROOM', 500),
  maxTextLength: 2000,
  rateLimits: {
    general: int('RATE_GENERAL_PER_MIN', 600),
    createRoom: int('RATE_CREATE_ROOM_PER_HOUR', 30),
    join: int('RATE_JOIN_PER_MIN', 60),
    post: int('RATE_POST_PER_MIN', 40),
  },
};

module.exports = config;
