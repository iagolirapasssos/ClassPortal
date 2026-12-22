// Utilidades compartilhadas pelas páginas.
import { isDemo, mode, isTestTab } from './api.js?v=2.1.4';

/* ---------- Elementos ---------- */

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** Ícone do Google Material Symbols. */
export function icon(name, extraClass = '') {
  return el('span', { class: `material-symbols-outlined ${extraClass}`.trim(), 'aria-hidden': 'true', text: name });
}

export function $(sel, root = document) {
  return root.querySelector(sel);
}

/* ---------- Sessões salvas no navegador ---------- */

const SESSIONS_KEY = isTestTab
  ? 'classportal.test.sessions'
  : mode === 'server' || !mode
    ? 'classportal.sessions'
    : `classportal.${mode}.sessions`;
// Na aba de teste as sessões ficam só nesta aba (sessionStorage).
const box = isTestTab ? sessionStorage : localStorage;

/** Mantém o ?teste=1 nos links da aba de teste. */
export function pageUrl(path) {
  if (!isTestTab) return path;
  return path + (path.includes('?') ? '&' : '?') + 'teste=1';
}

export const sessions = {
  all() {
    try {
      return JSON.parse(box.getItem(SESSIONS_KEY)) || {};
    } catch {
      return {};
    }
  },
  get(code) {
    return this.all()[String(code || '').toUpperCase()] || null;
  },
  set(code, data) {
    const all = this.all();
    all[code] = { ...all[code], ...data, savedAt: new Date().toISOString() };
    box.setItem(SESSIONS_KEY, JSON.stringify(all));
  },
  remove(code) {
    const all = this.all();
    delete all[code];
    box.setItem(SESSIONS_KEY, JSON.stringify(all));
  },
};

/* ---------- Avisos ---------- */

let toastBox;
export function toast(message, type = 'info') {
  if (!toastBox) {
    toastBox = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastBox);
  }
  const names = { info: 'info', ok: 'check_circle', error: 'error' };
  const t = el('div', { class: `toast toast-${type}` }, icon(names[type] || 'info'), el('span', { text: message }));
  toastBox.append(t);
  setTimeout(() => t.classList.add('out'), 3500);
  setTimeout(() => t.remove(), 4000);
}

/** Caixa de confirmação própria (funciona em WebView, onde confirm() pode falhar). */
export function confirmDialog({ title, message, confirmText = 'Confirmar', danger = false }) {
  return new Promise((resolve) => {
    const close = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
    };
    const okBtn = el('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onclick: () => close(true) }, confirmText);
    const overlay = el(
      'div',
      { class: 'overlay', onclick: (e) => e.target === overlay && close(false) },
      el(
        'div',
        { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-title' },
        el('h3', { id: 'dlg-title', text: title }),
        el('p', { text: message }),
        el('div', { class: 'dialog-actions' }, el('button', { class: 'btn btn-ghost', onclick: () => close(false) }, 'Cancelar'), okBtn)
      )
    );
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}

/* ---------- Formatação ---------- */

const dateFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
export function formatDate(iso) {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'agora';
  if (diff < 3600) return `há ${Math.floor(diff / 60)} min`;
  return dateFmt.format(d);
}

export function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/* ---------- Imagens ---------- */

/**
 * Reduz a imagem antes do envio (economiza internet e espaço).
 * Mantém PNG quando há transparência (desenhos), senão usa JPEG.
 */
export async function compressImage(file, { maxSide = 1600, quality = 0.85 } = {}) {
  if (!file || !file.type.startsWith('image/') || file.type === 'image/gif') return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 600 * 1024) {
    bitmap.close && bitmap.close();
    return file;
  }
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close && bitmap.close();
  const keepPng = file.type === 'image/png' && hasTransparency(ctx, w, h);
  const type = keepPng ? 'image/png' : 'image/jpeg';
  if (!keepPng) {
    // JPEG não tem transparência: fundo branco.
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  const blob = await new Promise((r) => canvas.toBlob(r, type, quality));
  if (!blob) return file;
  const name = (file.name || 'imagem').replace(/\.\w+$/, '') + (keepPng ? '.png' : '.jpg');
  return new File([blob], name, { type });
}

function hasTransparency(ctx, w, h) {
  const step = Math.max(1, Math.floor((w * h) / 40000));
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < data.length; i += 4 * step) if (data[i] < 250) return true;
  return false;
}

/* ---------- Partes comuns da página ---------- */

export function renderDemoBanner() {
  if (isTestTab) {
    document.querySelectorAll('a[href="index.html"]').forEach((a) => a.setAttribute('href', pageUrl('index.html')));
    document.body.prepend(
      el('div', { class: 'demo-banner' }, icon('visibility'), el('span', {}, el('strong', { text: 'Teste como aluno. ' }), 'Esta aba age como o celular de um aluno.'))
    );
    return;
  }
  if (mode === 'p2p') {
    if (!document.getElementById('joinForm')) return;
    document.body.prepend(
      el(
        'div',
        { class: 'demo-banner info-banner' },
        icon('wifi_tethering'),
        el(
          'span',
          {},
          el('strong', { text: 'Sem servidor. ' }),
          'A sala fica guardada no aparelho do professor e abre para os alunos enquanto ele estiver com a página da sala aberta.'
        )
      )
    );
    return;
  }
  if (!isDemo) return;
  const bar = el(
    'div',
    { class: 'demo-banner' },
    icon('science'),
    el(
      'span',
      {},
      el('strong', { text: 'Demonstração. ' }),
      'Tudo fica salvo só neste navegador. Abra outra aba para testar como aluno. Para usar com a turma, instale o servidor (veja o README no GitHub).'
    )
  );
  document.body.prepend(bar);
}

export function roomLink(code, fp) {
  const url = new URL('index.html', window.location.href);
  url.search = '';
  url.hash = fp ? `k=${fp}` : '';
  url.searchParams.set('code', code);
  return url.toString();
}

/** Seis letras da identidade da sala, para conferir de olho. */
export const shortId = (fp) => (fp ? fp.slice(0, 6).toUpperCase() : '');
