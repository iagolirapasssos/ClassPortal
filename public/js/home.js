import { api, isDemo, isTestTab } from './api.js?v=2.1.1';
import { pins } from './p2p.js?v=2.1.1';
import { $, el, icon, sessions, toast, confirmDialog, renderDemoBanner, pageUrl } from './common.js?v=2.1.1';

renderDemoBanner();

const joinForm = $('#joinForm');
const joinCode = $('#joinCode');
const joinName = $('#joinName');
const joinRoomName = $('#joinRoomName');
const createForm = $('#createForm');
const createName = $('#createName');
const createTeacher = $('#createTeacher');
const sampleBtn = $('#sampleBtn');

const goRoom = (code) => {
  window.location.href = pageUrl(`room.html?code=${encodeURIComponent(code)}`);
};

function setBusy(form, busy) {
  form.querySelectorAll('button, input').forEach((n) => (n.disabled = busy));
  form.classList.toggle('busy', busy);
}

const normalize = (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

// Nome salvo da última vez.
const lastName = localStorage.getItem('classportal.lastName');
if (lastName) {
  joinName.value = lastName;
}

let lookupTimer;
joinCode.addEventListener('input', () => {
  const pos = joinCode.selectionStart;
  joinCode.value = normalize(joinCode.value);
  joinCode.setSelectionRange(pos, pos);
  clearTimeout(lookupTimer);
  joinRoomName.hidden = true;
  if (joinCode.value.length === 6) lookupTimer = setTimeout(() => lookup(joinCode.value), 250);
});

async function lookup(code) {
  if (api.mode === 'p2p') {
    joinRoomName.hidden = false;
    joinRoomName.replaceChildren(icon('sync', 'inline'), ' Procurando a sala...');
  }
  try {
    const { room } = await api.getRoom(code);
    joinRoomName.hidden = false;
    joinRoomName.replaceChildren(icon('check_circle', 'ok'), ` Sala: ${room.name} (${room.teacherName})`);
  } catch (err) {
    joinRoomName.hidden = false;
    if (err.status === 404) {
      joinRoomName.replaceChildren(icon('error', 'bad'), ' Nenhuma sala com esse código.');
    } else if (err.status === 503) {
      joinRoomName.replaceChildren(icon('schedule', 'bad'), ' O professor ainda não abriu esta sala. Ele precisa estar com ela aberta.');
    } else {
      joinRoomName.replaceChildren(icon('error', 'bad'), ` ${err.message}`);
    }
  }
}

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = normalize(joinCode.value);
  const name = joinName.value.trim();
  if (code.length !== 6) return toast('O código da sala tem 6 letras e números.', 'error');
  if (sessions.get(code)) return goRoom(code);
  if (!name) return toast('Informe seu nome.', 'error');
  setBusy(joinForm, true);
  try {
    const res = await api.join(code, name);
    localStorage.setItem('classportal.lastName', name);
    sessions.set(res.room.code, { token: res.token, role: 'student', name, roomName: res.room.name });
    goRoom(res.room.code);
  } catch (err) {
    toast(err.message, 'error');
    setBusy(joinForm, false);
  }
});

createForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = createName.value.trim();
  const teacher = createTeacher.value.trim() || 'Professor(a)';
  if (!name) return toast('Informe o nome da sala.', 'error');
  setBusy(createForm, true);
  try {
    const res = await api.createRoom(name, teacher);
    sessions.set(res.room.code, { token: res.token, role: 'teacher', name: teacher, roomName: res.room.name });
    goRoom(res.room.code);
  } catch (err) {
    toast(err.message, 'error');
    setBusy(createForm, false);
  }
});

/* Aba de teste: só entra como aluno */
if (isTestTab) createForm.closest('.card').hidden = true;

/* Sala de exemplo (só na demonstração) */
if (isDemo) {
  sampleBtn.hidden = false;
  sampleBtn.addEventListener('click', async () => {
    setBusy(createForm, true);
    try {
      const { room, token } = await api.createRoom('Exemplo - 8º ano A', 'Prof. Iago');
      sessions.set(room.code, { token, role: 'teacher', name: 'Prof. Iago', roomName: room.name });
      await api.createPost(room.code, token, {
        text: 'Bem-vindos! Publiquem aqui uma foto ou desenho do experimento de hoje e escrevam o que observaram.',
      });
      const aluno = await api.join(room.code, 'Maria Souza');
      await api.createPost(room.code, aluno.token, {
        text: 'Quando aumentamos a inclinação da rampa, o carrinho chegou mais rápido ao final.',
      });
      const aluno2 = await api.join(room.code, 'João Pedro');
      await api.createPost(room.code, aluno2.token, { text: 'Nosso grupo mediu 2,4 segundos na rampa mais baixa.' });
      goRoom(room.code);
    } catch (err) {
      toast(err.message, 'error');
      setBusy(createForm, false);
    }
  });
}

/* Salas salvas neste aparelho */
function renderMyRooms() {
  const all = Object.entries(sessions.all()).sort((a, b) => (b[1].savedAt || '').localeCompare(a[1].savedAt || ''));
  const list = $('#myRooms');
  $('#mySection').hidden = all.length === 0;
  list.replaceChildren(
    ...all.map(([code, s]) =>
      el(
        'li',
        { class: 'room-item' },
        el('a', { class: 'room-item-main', href: pageUrl(`room.html?code=${encodeURIComponent(code)}`) },
          icon(s.role === 'teacher' ? 'school' : 'person'),
          el('span', { class: 'room-item-text' },
            el('strong', { text: s.roomName || code }),
            el('small', { text: `${code} · ${s.role === 'teacher' ? 'professor' : `aluno: ${s.name}`}` })
          )
        ),
        el('button', {
          class: 'icon-btn',
          title: 'Tirar da lista',
          'aria-label': `Tirar ${s.roomName || code} da lista`,
          onclick: async () => {
            const ok = await confirmDialog({
              title: 'Tirar sala da lista?',
              message:
                s.role === 'teacher'
                  ? 'A sala continua existindo, mas este aparelho perde o acesso de professor a ela. Para apagar a sala, abra-a e use "Apagar sala".'
                  : 'Você poderá entrar de novo com o código.',
              confirmText: 'Tirar da lista',
              danger: s.role === 'teacher',
            });
            if (ok) {
              sessions.remove(code);
              renderMyRooms();
            }
          },
        }, icon('close'))
      )
    )
  );
}
renderMyRooms();

/* Link de convite: index.html?code=XXXXXX */
const params = new URLSearchParams(window.location.search);
const invited = normalize(params.get('code') || '');
// Identidade do professor vinda do link de convite (#k=...): o aparelho só
// aceita a sala se ela assinar com essa chave.
const linkFp = new URLSearchParams(window.location.hash.slice(1)).get('k');
if (invited && linkFp && api.mode === 'p2p') {
  const pinned = pins.get(invited);
  if (!pinned) pins.set(invited, linkFp);
  else if (pinned !== linkFp) toast('Este convite tem uma identidade diferente da sala que você já conhece. Confira com o professor.', 'error');
}
if (invited) {
  joinCode.value = invited;
  if (sessions.get(invited)) goRoom(invited);
  else {
    lookup(invited);
    joinName.focus();
  }
}
