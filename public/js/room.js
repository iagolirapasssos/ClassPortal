import { api } from './api.js?v=2.0.1';
import { $, el, icon, sessions, toast, confirmDialog, formatDate, initials, copyText, compressImage, renderDemoBanner, roomLink } from './common.js?v=2.0.1';
import { openDrawing } from './draw.js?v=2.0.1';

renderDemoBanner();

const params = new URLSearchParams(window.location.search);
const code = String(params.get('code') || params.get('room') || '').toUpperCase();
const session = sessions.get(code);
if (!code || !session) {
  window.location.replace(code ? `index.html?code=${encodeURIComponent(code)}` : 'index.html');
  throw new Error('sem sessão');
}

const isTeacher = session.role === 'teacher';
const postsBox = $('#posts');
const emptyState = $('#emptyState');
const postText = $('#postText');
const postImage = $('#postImage');
const postBtn = $('#postBtn');
const preview = $('#preview');
const previewImg = $('#previewImg');
const charCount = $('#charCount');
const lockBtn = $('#lockBtn');

let rev = 0;
let room = null;
let pendingImage = null;
let previewUrl = null;
let sending = false;
let timer = null;

$('#roomCode').textContent = code;
document.title = `${session.roomName || code} - ClassPortal`;

/* ---------- Cabeçalho ---------- */

function renderHeader() {
  if (!room) return;
  $('#roomName').textContent = room.name;
  document.title = `${room.name} - ClassPortal`;
  $('#roomMeta').replaceChildren(
    icon(isTeacher ? 'school' : 'person', 'inline'),
    isTeacher ? ` Você é o professor desta sala` : ` Você entrou como ${session.name} · Professor: ${room.teacherName}`
  );
  $('#lockedBanner').hidden = isTeacher || !room.locked;
  $('#composer').classList.toggle('disabled', !isTeacher && room.locked);
  postText.disabled = !isTeacher && room.locked;
  if (isTeacher) {
    $('#teacherBar').hidden = false;
    lockBtn.replaceChildren(
      icon(room.locked ? 'lock_open' : 'lock'),
      room.locked ? 'Liberar publicações' : 'Pausar publicações'
    );
  }
  if (session.roomName !== room.name) sessions.set(code, { roomName: room.name });
}

$('#copyCode').addEventListener('click', async () => {
  toast((await copyText(code)) ? 'Código copiado.' : 'Não foi possível copiar.', 'ok');
});
$('#copyLink').addEventListener('click', async () => {
  const ok = await copyText(roomLink(code));
  toast(ok ? 'Link de convite copiado. Envie para os alunos.' : 'Não foi possível copiar.', ok ? 'ok' : 'error');
});

if (isTeacher) {
  lockBtn.addEventListener('click', async () => {
    lockBtn.disabled = true;
    try {
      const res = await api.updateRoom(code, session.token, { locked: !room.locked });
      room = res.room;
      renderHeader();
      toast(room.locked ? 'Publicações dos alunos pausadas.' : 'Publicações liberadas.', 'ok');
      refresh(true);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      lockBtn.disabled = false;
    }
  });

  $('#deleteRoomBtn').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Apagar a sala?',
      message: `A sala "${room ? room.name : code}" e todas as publicações serão apagadas para todos. Não dá para desfazer.`,
      confirmText: 'Apagar sala',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteRoom(code, session.token);
      sessions.remove(code);
      window.location.href = 'index.html';
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

/* ---------- Mural ---------- */

function postCard(p) {
  const card = el('article', { class: `post${p.role === 'teacher' ? ' post-teacher' : ''}`, 'data-id': p.id });
  const head = el(
    'header',
    { class: 'post-head' },
    el('span', { class: 'avatar', 'aria-hidden': 'true', text: initials(p.authorName) }),
    el(
      'div',
      { class: 'post-author' },
      el('strong', { text: p.authorName }),
      p.role === 'teacher' ? el('span', { class: 'badge' }, icon('school'), 'Professor') : null,
      el('time', { datetime: p.createdAt, title: new Date(p.createdAt).toLocaleString('pt-BR'), text: formatDate(p.createdAt) })
    ),
    p.canDelete
      ? el('button', { class: 'icon-btn', title: 'Apagar publicação', 'aria-label': 'Apagar publicação', onclick: () => removePost(p) }, icon('delete'))
      : null
  );
  card.append(head);
  if (p.text) card.append(el('p', { class: 'post-text', text: p.text }));
  if (p.imageUrl) {
    const src = api.mediaUrl(p.imageUrl);
    const img = el('img', { src, alt: `Imagem publicada por ${p.authorName}`, loading: 'lazy' });
    card.append(el('button', { class: 'post-image', title: 'Ver em tamanho maior', onclick: () => openLightbox(src) }, img));
  }
  return card;
}

function renderPosts(posts) {
  const sorted = posts.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  postsBox.replaceChildren(...sorted.map(postCard));
  emptyState.hidden = sorted.length > 0;
}

async function removePost(p) {
  const ok = await confirmDialog({ title: 'Apagar publicação?', message: 'Ela sai do mural para todos.', confirmText: 'Apagar', danger: true });
  if (!ok) return;
  try {
    await api.deletePost(code, session.token, p.id);
    refresh(true);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openLightbox(src) {
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  const box = el(
    'div',
    { class: 'overlay lightbox', onclick: close },
    el('img', { src, alt: 'Imagem ampliada' }),
    el('button', { class: 'icon-btn lightbox-close', 'aria-label': 'Fechar' }, icon('close'))
  );
  document.addEventListener('keydown', onKey);
  document.body.append(box);
}

let refreshing = false;
async function refresh(force = false) {
  if (refreshing) return;
  refreshing = true;
  try {
    const res = await api.listPosts(code, session.token, force ? undefined : rev);
    if (res.changed) {
      rev = res.rev;
      room = res.room;
      renderHeader();
      renderPosts(res.posts);
      if (isTeacher && typeof res.students === 'number') $('#studentsCount').textContent = res.students;
    }
  } catch (err) {
    if (err.status === 404) {
      sessions.remove(code);
      toast('Esta sala foi apagada.', 'error');
      setTimeout(() => (window.location.href = 'index.html'), 1500);
      stopPolling();
    } else if (err.status === 401) {
      sessions.remove(code);
      window.location.replace(`index.html?code=${encodeURIComponent(code)}`);
      stopPolling();
    } else if (!rev) {
      $('#roomName').textContent = 'Não foi possível abrir a sala';
      toast(err.message, 'error');
    }
  } finally {
    refreshing = false;
  }
}

function startPolling() {
  stopPolling();
  timer = setInterval(() => refresh(), document.hidden ? 20000 : 4000);
}
function stopPolling() {
  clearInterval(timer);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
  startPolling();
});
api.subscribe(() => refresh());

/* ---------- Nova publicação ---------- */

function setImage(file) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  pendingImage = file;
  previewUrl = file ? URL.createObjectURL(file) : null;
  preview.hidden = !file;
  previewImg.src = previewUrl || '';
}

postImage.addEventListener('change', async () => {
  const file = postImage.files[0];
  postImage.value = '';
  if (!file) return;
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return toast('Use uma imagem PNG, JPG, GIF ou WEBP.', 'error');
  setImage(await compressImage(file, api.mode === 'demo' ? { maxSide: 1000, quality: 0.8 } : undefined));
});
$('#removeImage').addEventListener('click', () => setImage(null));

$('#drawBtn').addEventListener('click', async () => {
  const file = await openDrawing();
  if (file) setImage(await compressImage(file, api.mode === 'demo' ? { maxSide: 1000, quality: 0.8 } : undefined));
});

postText.addEventListener('input', () => {
  charCount.textContent = `${postText.value.length}/2000`;
});
postText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    send();
  }
});
postBtn.addEventListener('click', send);

async function send() {
  if (sending) return;
  const text = postText.value.trim();
  if (!text && !pendingImage) return toast('Escreva um texto ou anexe uma imagem.', 'error');
  sending = true;
  postBtn.disabled = true;
  try {
    await api.createPost(code, session.token, { text, image: pendingImage });
    postText.value = '';
    charCount.textContent = '0/2000';
    setImage(null);
    await refresh(true);
  } catch (err) {
    toast(err.message, 'error');
    if (err.status === 423) refresh(true);
  } finally {
    sending = false;
    postBtn.disabled = false;
  }
}

refresh(true);
startPolling();
