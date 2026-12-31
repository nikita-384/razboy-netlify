// Open games: list, Telegram sign-up links, and the organiser's tools (same admin key as in the game).
const $ = id => document.getElementById(id);
const ADMIN_KEY = 'otryv:admin';
const store = {get: k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }, remove: k => { try { localStorage.removeItem(k); } catch {} }};
let key = store.get(ADMIN_KEY), info = {bot: null, channel: null, events: []};

const months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const fmtTime = d => d.toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'});
const fmtDay = d => d.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'});
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
function el(tag, props = {}, ...kids) { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); } for (const c of kids) if (c) e.append(c); return e; }

async function api(action, body) {
  const res = await fetch('/api/' + action, body ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...body, key})} : {cache: 'no-store'});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Не удалось связаться с сервером.');
  return data;
}

function card(ev) {
  const d = new Date(ev.starts), now = Date.now(), live = ev.starts <= now, free = ev.capacity - ev.taken;
  const signup = info.bot ? `https://t.me/${info.bot}?start=ev_${ev.id}` : null;
  const box = el('article', {class: 'game' + (free <= 0 ? ' full' : ''), id: ev.id},
    el('div', {class: 'date'}, el('span', {class: 'd', text: String(d.getDate())}), el('span', {class: 'm', text: months[d.getMonth()]}), el('span', {class: 't', text: fmtTime(d)})),
    (() => { const h = el('h2', {text: ev.title}); if (live) h.append(el('span', {class: 'badge live', text: 'идёт'})); else if (free <= 0) h.append(el('span', {class: 'badge', text: 'лист ожидания'})); return h; })(),
    el('p', {class: 'meta', text: `${fmtDay(d)}, ${fmtTime(d)} · ${ev.duration} мин · ${ev.place}${ev.address ? ', ' + ev.address : ''}`}),
    el('div', {class: 'seats'}, el('span', {text: free > 0 ? `Свободно ${free} ${plural(free, 'место', 'места', 'мест')} из ${ev.capacity}` : `Все ${ev.capacity} мест заняты${ev.waiting ? ` · в ожидании ${ev.waiting}` : ''}`}),
      (() => { const b = el('span', {class: 'bar'}); b.append(el('i', {style: `width:${Math.round(100 * ev.taken / ev.capacity)}%`})); return b; })()),
    ev.note ? el('p', {class: 'note', text: ev.note}) : null);
  const actions = el('div', {class: 'actions'});
  if (live) actions.append(el('span', {class: 'meta', text: 'Игра уже началась — записанные получили ссылку на комнату в Telegram.'}));
  else if (signup) actions.append(el('a', {class: 'btn primary', href: signup, target: '_blank', rel: 'noopener', text: free > 0 ? 'Записаться в Telegram' : 'Встать в лист ожидания'}));
  else actions.append(el('span', {class: 'meta', text: 'Запись через Telegram скоро откроется.'}));
  actions.append(el('button', {class: 'btn ghost small', type: 'button', text: 'Поделиться', onclick: () => share(ev)}));
  box.append(actions);
  if (key) box.append(orgTools(ev));
  return box;
}

async function share(ev) {
  const url = `${location.origin}/games#${ev.id}`, text = `${ev.title}: ${fmtDay(new Date(ev.starts))}, ${fmtTime(new Date(ev.starts))}, ${ev.place}`;
  try { if (navigator.share) return await navigator.share({title: 'ОТРЫВ', text, url}); } catch { return; }
  try { await navigator.clipboard.writeText(url); alert('Ссылка скопирована: ' + url); } catch { prompt('Ссылка на игру:', url); }
}

function orgTools(ev) {
  const err = el('p', {class: 'err'}), list = el('ol');
  const link = el('input', {type: 'url', placeholder: location.origin + '/play#room=…', 'aria-label': 'Ссылка на комнату'});
  const tools = el('div', {class: 'org-tools'},
    el('p', {class: 'meta', text: ev.roomOpen ? '✅ Ссылка на комнату разослана записавшимся.' : 'Когда создашь комнату в игре, вставь сюда ссылку — бот разошлёт её всем записавшимся.'}),
    el('div', {class: 'linkrow'}, link, el('button', {class: 'btn primary small', type: 'button', text: 'Разослать', onclick: async () => {
      err.textContent = '';
      try { await api('event-update', {id: ev.id, roomLink: link.value.trim()}); await load(); } catch (e) { err.textContent = e.message; }
    }})),
    el('div', {class: 'row'},
      el('button', {class: 'btn ghost small', type: 'button', text: 'Кто записался', onclick: async () => {
        err.textContent = '';
        try { const r = await api('event-people', {id: ev.id}); list.replaceChildren(...(r.people.length ? r.people.map(p => el('li', {class: p.place > r.capacity ? 'wait' : '', text: p.name + (p.place > r.capacity ? ' (ожидание)' : '')})) : [el('li', {text: 'Пока никого'})])); } catch (e) { err.textContent = e.message; }
      }}),
      el('button', {class: 'btn ghost small', type: 'button', text: 'Отменить игру', onclick: async () => {
        if (!confirm('Отменить игру? Бот сообщит всем записавшимся.')) return;
        try { await api('event-update', {id: ev.id, cancel: true}); await load(); } catch (e) { err.textContent = e.message; }
      }})),
    list, err);
  return tools;
}

async function load() {
  try { info = await api('events'); } catch (e) { $('list').replaceChildren(el('div', {class: 'empty', text: e.message})); return; }
  $('botStatus').textContent = info.bot ? `✅ Подключён: @${info.bot}. Чтобы сменить бота, вставь новый токен.` : 'Бот ещё не подключён — без него записаться нельзя.';
  if (info.channel) { $('channelNote').hidden = false; $('channelLink').href = 'https://t.me/' + info.channel; $('channelLink').textContent = '@' + info.channel; }
  const events = info.events.filter(e => !e.canceled);
  if (!events.length) {
    const box = el('div', {class: 'empty'}, el('b', {text: 'Открытых игр пока нет'}), el('span', {text: 'Следи за анонсами в канале — или собери свою компанию прямо сейчас.'}), el('br'));
    if (info.channel) box.append(el('a', {class: 'btn ghost', href: 'https://t.me/' + info.channel, target: '_blank', rel: 'noopener', text: 'Канал в Telegram'}), ' ');
    box.append(el('a', {class: 'btn primary', href: '/play', text: 'Создать свою игру'}));
    $('list').replaceChildren(box);
  } else $('list').replaceChildren(...events.map(card));
  const want = location.hash.slice(1);
  if (/^[a-f0-9]{12}$/.test(want) && $(want)) { $(want).classList.add('hl'); $(want).scrollIntoView({block: 'center'}); }
}

function setOrg(on) {
  $('org').hidden = !on; $('botPanel').hidden = !on; $('orgOpen').hidden = on; $('orgLogin').hidden = true;
}

document.addEventListener('DOMContentLoaded', () => {
  setOrg(!!key);
  $('orgOpen').onclick = () => { $('orgLogin').hidden = false; $('orgOpen').hidden = true; $('orgKey').focus(); };
  $('orgLogin').onsubmit = async e => {
    e.preventDefault(); const k = $('orgKey').value.trim(); if (!k) return;
    try {
      const r = await fetch('/api/admin', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({key: k})});
      const d = await r.json().catch(() => ({})); if (!r.ok || !d.admin) throw new Error(d.error || 'Неверный ключ.');
      key = k; store.set(ADMIN_KEY, k); $('orgKey').value = ''; setOrg(true); load();
    } catch (err) { $('orgLoginError').textContent = err.message; }
  };
  $('orgLogout').onclick = () => { key = ''; store.remove(ADMIN_KEY); setOrg(false); load(); };
  $('botForm').onsubmit = async e => {
    e.preventDefault(); $('botError').textContent = '';
    const token = $('botToken').value.trim(); if (!token) return;
    const btn = e.submitter; if (btn) btn.disabled = true;
    try { const r = await api('bot-token', {token}); $('botToken').value = ''; await new Promise(r => setTimeout(r, 1500)); await load(); $('botError').replaceChildren(el('span', {class: 'ok', text: `Готово: бот @${r.bot} работает.`})); }
    catch (err) { $('botError').textContent = err.message; } finally { if (btn) btn.disabled = false; }
  };
  const f = $('createForm');
  const soon = new Date(Date.now() + 2 * 86400000); soon.setHours(16, 0, 0, 0);
  f.starts.value = new Date(soon - soon.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  f.onsubmit = async e => {
    e.preventDefault(); $('createError').textContent = '';
    const starts = new Date(f.starts.value).getTime();
    try {
      const r = await api('event-create', {title: f.title.value, place: f.place.value, address: f.address.value, note: f.note.value, starts, duration: Number(f.duration.value), capacity: Number(f.capacity.value)});
      f.place.value = f.address.value = f.note.value = '';
      location.hash = r.event.id; await load();
      $('createError').innerHTML = ''; $('createError').append(el('span', {class: 'ok', text: info.bot ? 'Игра создана — бот опубликует анонс в канале в течение минуты.' : 'Игра создана. Бот ещё не подключён — анонс в канал не уйдёт.'}));
    } catch (err) { $('createError').textContent = err.message; }
  };
  load();
});
