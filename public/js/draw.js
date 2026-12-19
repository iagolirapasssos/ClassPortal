// Editor de desenho simples, sem bibliotecas: lápis, borracha, balde de tinta,
// cores, espessura, desfazer, limpar e imagem de fundo. Funciona com mouse e toque.
import { el, icon, toast, confirmDialog } from './common.js?v=2.0.1';

const COLORS = ['#111827', '#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899', '#ffffff'];
const W = 960;
const H = 720;

function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function floodFill(ctx, x, y, hex) {
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const [r, g, b] = hexToRgb(hex);
  const start = (y * W + x) * 4;
  const sr = d[start];
  const sg = d[start + 1];
  const sb = d[start + 2];
  if (Math.abs(sr - r) + Math.abs(sg - g) + Math.abs(sb - b) < 8) return;
  const tol = 48;
  const match = (i) => Math.abs(d[i] - sr) + Math.abs(d[i + 1] - sg) + Math.abs(d[i + 2] - sb) <= tol;
  const stack = [[x, y]];
  const seen = new Uint8Array(W * H);
  while (stack.length) {
    const [px, py] = stack.pop();
    let cx = px;
    while (cx >= 0 && !seen[py * W + cx] && match((py * W + cx) * 4)) cx--;
    cx++;
    let up = false;
    let down = false;
    while (cx < W && !seen[py * W + cx] && match((py * W + cx) * 4)) {
      const i = (py * W + cx) * 4;
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = 255;
      seen[py * W + cx] = 1;
      if (py > 0) {
        const m = !seen[(py - 1) * W + cx] && match(((py - 1) * W + cx) * 4);
        if (m && !up) stack.push([cx, py - 1]);
        up = m;
      }
      if (py < H - 1) {
        const m = !seen[(py + 1) * W + cx] && match(((py + 1) * W + cx) * 4);
        if (m && !down) stack.push([cx, py + 1]);
        down = m;
      }
      cx++;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Abre o editor. Resolve com um File PNG, ou null se cancelar. */
export function openDrawing() {
  return new Promise((resolve) => {
    let tool = 'pen';
    let color = COLORS[0];
    let size = 6;
    let drawing = false;
    let last = null;
    let dirty = false;
    const undo = [];

    const canvas = el('canvas', { width: W, height: H, class: 'draw-canvas', 'aria-label': 'Área de desenho' });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);

    const pushUndo = () => {
      undo.push(ctx.getImageData(0, 0, W, H));
      if (undo.length > 25) undo.shift();
      undoBtn.disabled = false;
    };

    const toolBtn = (name, ic, label) =>
      el('button', { class: 'tool', 'data-tool': name, title: label, 'aria-label': label, onclick: () => setTool(name) }, icon(ic));

    const tools = el('div', { class: 'tool-group' }, toolBtn('pen', 'edit', 'Lápis'), toolBtn('eraser', 'ink_eraser', 'Borracha'), toolBtn('fill', 'format_color_fill', 'Balde de tinta'));

    const customColor = el('input', { type: 'color', value: color, title: 'Outra cor', 'aria-label': 'Escolher outra cor' });
    const swatches = el(
      'div',
      { class: 'swatches' },
      COLORS.map((c) =>
        el('button', {
          class: 'swatch',
          style: `background:${c}`,
          title: c,
          'aria-label': `Cor ${c}`,
          'data-color': c,
          onclick: () => setColor(c),
        })
      ),
      customColor
    );
    customColor.addEventListener('input', () => setColor(customColor.value));

    const sizeInput = el('input', { type: 'range', min: 2, max: 60, value: size, 'aria-label': 'Espessura' });
    const sizeLabel = el('span', { class: 'small muted', text: `${size}px` });
    sizeInput.addEventListener('input', () => {
      size = Number(sizeInput.value);
      sizeLabel.textContent = `${size}px`;
    });

    const undoBtn = el('button', { class: 'tool', title: 'Desfazer', 'aria-label': 'Desfazer', disabled: true, onclick: doUndo }, icon('undo'));
    const clearBtn = el('button', {
      class: 'tool',
      title: 'Limpar tudo',
      'aria-label': 'Limpar tudo',
      onclick: () => {
        pushUndo();
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, W, H);
        dirty = true;
      },
    }, icon('delete_sweep'));
    const bgInput = el('input', { type: 'file', accept: 'image/*', hidden: true });
    const bgBtn = el('label', { class: 'tool', title: 'Colocar imagem de fundo', 'aria-label': 'Colocar imagem de fundo' }, icon('image'), bgInput);
    bgInput.addEventListener('change', async () => {
      const file = bgInput.files[0];
      bgInput.value = '';
      if (!file) return;
      try {
        const bmp = await createImageBitmap(file);
        pushUndo();
        const s = Math.min(W / bmp.width, H / bmp.height);
        const w = bmp.width * s;
        const h = bmp.height * s;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, W, H);
        ctx.drawImage(bmp, (W - w) / 2, (H - h) / 2, w, h);
        dirty = true;
      } catch {
        toast('Não foi possível abrir essa imagem.', 'error');
      }
    });

    function setTool(t) {
      tool = t;
      tools.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
      canvas.style.cursor = t === 'fill' ? 'cell' : 'crosshair';
    }
    function setColor(c) {
      color = c;
      swatches.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', b.dataset.color === c));
      if (tool === 'eraser') setTool('pen');
    }
    function doUndo() {
      const img = undo.pop();
      if (img) ctx.putImageData(img, 0, 0);
      undoBtn.disabled = undo.length === 0;
    }

    const point = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(W - 1, ((e.clientX - r.left) * W) / r.width)),
        y: Math.max(0, Math.min(H - 1, ((e.clientY - r.top) * H) / r.height)),
      };
    };

    function stroke(a, b) {
      ctx.strokeStyle = tool === 'eraser' ? '#ffffff' : color;
      ctx.lineWidth = tool === 'eraser' ? size * 2.5 : size;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const p = point(e);
      pushUndo();
      dirty = true;
      if (tool === 'fill') {
        floodFill(ctx, Math.floor(p.x), Math.floor(p.y), color);
        return;
      }
      canvas.setPointerCapture(e.pointerId);
      drawing = true;
      last = p;
      stroke(p, { x: p.x + 0.01, y: p.y + 0.01 });
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of events.length ? events : [e]) {
        const p = point(ev);
        stroke(last, p);
        last = p;
      }
    });
    const end = () => {
      drawing = false;
      last = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);

    async function close(useIt) {
      if (!useIt && dirty) {
        const ok = await confirmDialog({ title: 'Descartar desenho?', message: 'O que você desenhou será perdido.', confirmText: 'Descartar', danger: true });
        if (!ok) return;
      }
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (!useIt) return resolve(null);
      canvas.toBlob((blob) => resolve(blob ? new File([blob], 'desenho.png', { type: 'image/png' }) : null), 'image/png');
    }
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        doUndo();
      }
    };
    document.addEventListener('keydown', onKey);

    const overlay = el(
      'div',
      { class: 'overlay overlay-draw' },
      el(
        'div',
        { class: 'dialog dialog-draw', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Desenhar' },
        el('div', { class: 'draw-head' },
          el('h3', {}, icon('brush'), ' Desenhar'),
          el('button', { class: 'icon-btn', title: 'Fechar', 'aria-label': 'Fechar', onclick: () => close(false) }, icon('close'))
        ),
        el('div', { class: 'draw-toolbar' }, tools, swatches, el('div', { class: 'tool-group size' }, icon('line_weight'), sizeInput, sizeLabel), el('div', { class: 'tool-group' }, undoBtn, clearBtn, bgBtn)),
        el('div', { class: 'draw-stage' }, canvas),
        el('div', { class: 'dialog-actions' },
          el('button', { class: 'btn btn-ghost', onclick: () => close(false) }, 'Cancelar'),
          el('button', { class: 'btn btn-primary', onclick: () => close(true) }, icon('check'), 'Usar desenho')
        )
      )
    );
    document.body.append(overlay);
    setTool('pen');
    setColor(color);
  });
}
