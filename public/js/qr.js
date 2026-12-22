// Convite da sala em QR Code, em tela grande para projetar na aula.
import qrcode from '../vendor/qrcode/qrcode.mjs?v=2.1.4';
import { el, icon, toast, copyText } from './common.js?v=2.1.4';

const SVG = 'http://www.w3.org/2000/svg';

function matrix(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return { n, dark: (r, c) => qr.isDark(r, c) };
}

/** Desenha o QR Code como SVG (nítido em qualquer tamanho). */
export function qrSvg(text) {
  const { n, dark } = matrix(text);
  const quiet = 4;
  const size = n + quiet * 2;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  const bg = document.createElementNS(SVG, 'rect');
  bg.setAttribute('width', size);
  bg.setAttribute('height', size);
  bg.setAttribute('fill', '#ffffff');
  svg.append(bg);
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (dark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  }
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000000');
  svg.append(path);
  return svg;
}

/** Gera um PNG do QR Code com o código da sala embaixo (para imprimir). */
function qrPng(text, code, roomName) {
  const { n, dark } = matrix(text);
  const scale = 16;
  const quiet = 4;
  const side = (n + quiet * 2) * scale;
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side + 200;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (dark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  ctx.textAlign = 'center';
  ctx.font = 'bold 72px Inter, Arial, sans-serif';
  ctx.fillText(code.split('').join(' '), side / 2, side + 80);
  ctx.font = '36px Inter, Arial, sans-serif';
  ctx.fillText(roomName.slice(0, 50), side / 2, side + 150);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

export function openInviteQr({ code, roomName, link }) {
  const close = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && !document.fullscreenElement && close();

  const qr = qrSvg(link);
  qr.setAttribute('aria-label', `QR Code para entrar na sala ${code}`);

  const fullBtn = el('button', { class: 'btn btn-ghost btn-small', onclick: () => box.requestFullscreen && box.requestFullscreen().catch(() => {}) }, icon('fullscreen'), 'Tela cheia');
  if (!document.fullscreenEnabled) fullBtn.hidden = true;

  const box = el(
    'div',
    { class: 'dialog dialog-qr', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Convite em QR Code' },
    el('div', { class: 'draw-head' },
      el('h3', {}, icon('qr_code_2'), ' Entrar na sala'),
      el('button', { class: 'icon-btn', title: 'Fechar', 'aria-label': 'Fechar', onclick: close }, icon('close'))
    ),
    el('p', { class: 'qr-room', text: roomName }),
    el('div', { class: 'qr-box' }, qr),
    el('p', { class: 'qr-help', text: 'Aponte a câmera do celular para o QR Code, ou entre no site e digite o código:' }),
    el('p', { class: 'qr-code', text: code }),
    el('div', { class: 'dialog-actions qr-actions' },
      el('button', {
        class: 'btn btn-ghost btn-small',
        onclick: async () => {
          const ok = await copyText(link);
          toast(ok ? 'Link de convite copiado.' : 'Não foi possível copiar.', ok ? 'ok' : 'error');
        },
      }, icon('link'), 'Copiar convite'),
      el('button', {
        class: 'btn btn-ghost btn-small',
        onclick: async () => {
          const blob = await qrPng(link, code, roomName);
          if (!blob) return toast('Não foi possível gerar a imagem.', 'error');
          const url = URL.createObjectURL(blob);
          const a = el('a', { href: url, download: `convite-${code}.png` });
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        },
      }, icon('download'), 'Baixar para imprimir'),
      fullBtn
    )
  );
  const overlay = el('div', { class: 'overlay', onclick: (e) => e.target === overlay && close() }, box);
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
}
