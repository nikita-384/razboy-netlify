// Telegram bot for signing up to open games. Runs inside the game server (long polling, no webhook).
// Needs TELEGRAM_BOT_TOKEN in /etc/otryv.env; TELEGRAM_CHANNEL (default @otryvgame) gets announcements
// if the bot is an administrator there. The site links to t.me/<bot>?start=ev_<id>.
import {getEvent, countSignups, placeInLine, upcoming, setBotUsername} from './events.mjs';

const TZ = process.env.OTRYV_TZ || 'Europe/Samara';
const SITE = (process.env.OTRYV_SITE || 'https://otryvrun.ru').replace(/\/$/, '');
const DAY = 86400000, HOUR = 3600000;

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const when = ms => new Intl.DateTimeFormat('ru-RU', {timeZone: TZ, weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'}).format(new Date(Number(ms)));
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };

export function card(e, taken) {
  const free = Math.max(0, Number(e.capacity) - taken);
  return [`<b>${esc(e.title)}</b>`, `📅 ${esc(when(e.starts))} · ${e.duration} мин`, `📍 ${esc(e.place)}${e.address ? ', ' + esc(e.address) : ''}`,
    free ? `👥 Свободно ${free} ${plural(free, 'место', 'места', 'мест')} из ${e.capacity}` : `👥 Мест нет — можно встать в лист ожидания`,
    e.note ? `\n${esc(e.note)}` : ''].filter(Boolean).join('\n');
}

export function createBot({token, withDb, fetchImpl = fetch, log = console}) {
  const channel = process.env.TELEGRAM_CHANNEL || '@otryvgame';
  let username = null, offset = 0, stopped = false, timer = null;

  async function tg(method, body) {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(method === 'getUpdates' ? 40000 : 15000)});
    const data = await res.json().catch(() => ({}));
    if (!data.ok) { const err = new Error(`telegram ${method}: ${data.error_code || res.status}`); err.code = data.error_code; throw err; }
    return data.result;
  }
  const say = (chat, text, keyboard) => tg('sendMessage', {chat_id: chat, text, parse_mode: 'HTML', link_preview_options: {is_disabled: true}, ...(keyboard ? {reply_markup: {inline_keyboard: keyboard}} : {})});
  // People who blocked the bot just stop getting messages.
  const tell = (chat, text, keyboard) => say(chat, text, keyboard).catch(e => { if (e.code !== 403 && e.code !== 400) log.error('OTRYV bot: send failed', e.message); });

  const signupButtons = (e, place) => place
    ? [[{text: '❌ Отменить запись', callback_data: 'leave:' + e.id}], [{text: 'Подробнее на сайте', url: `${SITE}/games#${e.id}`}]]
    : [[{text: '✅ Записаться', callback_data: 'join:' + e.id}], [{text: 'Подробнее на сайте', url: `${SITE}/games#${e.id}`}]];

  async function status(db, e, tg_id) {
    const taken = await countSignups(db, e.id), place = await placeInLine(db, e.id, tg_id);
    let line = '';
    if (place && place <= e.capacity) line = `\n\n✅ <b>Ты записан.</b> Напомню за сутки и за час, а перед стартом пришлю ссылку на комнату.`;
    else if (place) line = `\n\n⏳ Ты в листе ожидания, ${place - e.capacity}-й в очереди. Если место освободится — сразу напишу.`;
    return {text: card(e, taken) + line, keyboard: signupButtons(e, place)};
  }

  async function showEvent(chat, id) {
    const out = await withDb(async db => {
      const e = await getEvent(db, id);
      if (!e || Number(e.canceled)) return {text: 'Эта игра отменена или не найдена. Ближайшие игры — /games'};
      if (Number(e.starts) + Number(e.duration) * 60000 < Date.now()) return {text: 'Эта игра уже прошла. Ближайшие игры — /games'};
      return status(db, e, chat);
    });
    await tell(chat, out.text, out.keyboard);
  }

  async function listGames(chat) {
    const rows = await withDb(async db => { const r = []; for (const e of await upcoming(db)) if (Number(e.starts) > Date.now()) r.push([e, await countSignups(db, e.id)]); return r; });
    if (!rows.length) return tell(chat, `Открытых игр пока нет. Анонсы — в канале ${esc(channel)}.`);
    await tell(chat, '<b>Ближайшие игры</b>\n\n' + rows.map(([e]) => `• ${esc(when(e.starts))} — ${esc(e.place)}`).join('\n'),
      rows.map(([e, n]) => [{text: `${when(e.starts)} · ${e.place} (${Math.max(0, e.capacity - n)} мест)`.slice(0, 60), callback_data: 'show:' + e.id}]));
  }

  async function myGames(chat) {
    const rows = await withDb(async db => {
      const list = (await db.prepare('SELECT e.* FROM signups s JOIN events e ON e.id=s.event WHERE s.tg=? AND e.canceled=0 AND e.starts>? ORDER BY e.starts').bind(chat, Date.now() - HOUR).all()).results;
      const r = []; for (const e of list) r.push([e, await placeInLine(db, e.id, chat)]); return r;
    });
    if (!rows.length) return tell(chat, 'Ты пока никуда не записан. Ближайшие игры — /games');
    await tell(chat, '<b>Твои записи</b>\n\n' + rows.map(([e, p]) => `• ${esc(when(e.starts))} — ${esc(e.place)}${p > e.capacity ? ' (лист ожидания)' : ''}`).join('\n'),
      rows.map(([e]) => [{text: `${when(e.starts)} · ${e.place}`.slice(0, 60), callback_data: 'show:' + e.id}]));
  }

  async function onMessage(m) {
    if (m.chat?.type !== 'private' || typeof m.text !== 'string') return;
    const chat = m.chat.id, [cmd, arg] = m.text.trim().split(/\s+/, 2);
    if (cmd === '/start' && /^ev_[a-f0-9]{12}$/.test(arg || '')) return showEvent(chat, arg.slice(3));
    if (cmd === '/games' || cmd === '/start') {
      if (cmd === '/start') await tell(chat, `Привет! Это бот записи на игры <b>ОТРЫВ</b> 🏃\n\nЗаписывайся на открытые игры в парках — я напомню о старте и пришлю ссылку на комнату.\n\n/games — ближайшие игры\n/my — мои записи\n\nСайт: ${SITE}`);
      return listGames(chat);
    }
    if (cmd === '/my') return myGames(chat);
    return tell(chat, '/games — ближайшие игры\n/my — мои записи');
  }

  async function onCallback(q) {
    const chat = q.from.id, [what, id] = String(q.data || '').split(':');
    const answer = text => tg('answerCallbackQuery', {callback_query_id: q.id, ...(text ? {text} : {})}).catch(() => {});
    if (q.message?.chat?.type !== 'private') return answer('Открой бота, чтобы записаться.');
    if (what === 'show') { await answer(); return showEvent(chat, id); }
    if (what !== 'join' && what !== 'leave') return answer();
    const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ').slice(0, 60) || 'Игрок';
    const out = await withDb(async db => {
      const e = await getEvent(db, id);
      if (!e || Number(e.canceled) || Number(e.starts) < Date.now()) return {toast: 'Запись на эту игру закрыта.'};
      await db.prepare('SELECT id FROM events WHERE id=? FOR UPDATE').bind(e.id).first();
      let promoted = null, toast;
      if (what === 'join') {
        await db.prepare('INSERT INTO signups(event,tg,name,at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING').bind(e.id, chat, name, Date.now()).run();
        const p = await placeInLine(db, e.id, chat); toast = p <= e.capacity ? 'Ты записан!' : 'Ты в листе ожидания';
      } else {
        const p = await placeInLine(db, e.id, chat);
        await db.prepare('DELETE FROM signups WHERE event=? AND tg=?').bind(e.id, chat).run();
        // The first person waiting takes the freed place.
        if (p && p <= e.capacity) promoted = (await db.prepare('SELECT tg FROM signups WHERE event=? ORDER BY at,tg LIMIT 1 OFFSET ?').bind(e.id, Number(e.capacity) - 1).first())?.tg ?? null;
        toast = 'Запись отменена';
      }
      return {toast, e, view: await status(db, e, chat), promoted};
    });
    await answer(out.toast);
    if (!out.view) return;
    await tg('editMessageText', {chat_id: chat, message_id: q.message.message_id, text: out.view.text, parse_mode: 'HTML', link_preview_options: {is_disabled: true}, reply_markup: {inline_keyboard: out.view.keyboard}}).catch(() => tell(chat, out.view.text, out.view.keyboard));
    if (out.promoted) await tell(out.promoted, `🎉 Освободилось место — ты в игре!\n\n${card(out.e, out.e.capacity)}`, signupButtons(out.e, 1));
  }

  // Reminders, room links, cancellations and channel announcements; runs every minute.
  async function tick() {
    const now = Date.now();
    const jobs = await withDb(async db => {
      const out = [];
      const events = (await db.prepare('SELECT * FROM events WHERE starts>? AND starts<?').bind(now - 6 * HOUR, now + 91 * DAY).all()).results;
      for (const e of events) {
        const starts = Number(e.starts), cap = Number(e.capacity);
        if (!Number(e.announced) && !Number(e.canceled) && starts > now) {
          await db.prepare('UPDATE events SET announced=1 WHERE id=?').bind(e.id).run();
          out.push({announce: e, taken: await countSignups(db, e.id)});
        }
        const people = (await db.prepare('SELECT * FROM signups WHERE event=? ORDER BY at,tg').bind(e.id).all()).results;
        for (const [i, p] of people.entries()) {
          const playing = i < cap, set = col => db.prepare(`UPDATE signups SET ${col}=1 WHERE event=? AND tg=?`).bind(e.id, p.tg).run();
          if (Number(e.canceled)) { if (!Number(p.cancel_sent) && starts > now) { await set('cancel_sent'); out.push({to: p.tg, text: `😔 Игра отменена организатором:\n\n<b>${esc(e.title)}</b>\n📅 ${esc(when(starts))}\n📍 ${esc(e.place)}\n\nДругие игры — /games`}); } continue; }
          if (!playing) continue;
          if (e.room_link && !Number(p.link_sent) && starts - now < 3 * HOUR && now < starts + Number(e.duration) * 60000) { await set('link_sent'); out.push({to: p.tg, text: `🔗 Комната игры открыта!\n\n<b>${esc(e.title)}</b> · ${esc(when(starts))}\n📍 ${esc(e.place)}\n\nЗаходи по ссылке, когда будешь на месте:`, keyboard: [[{text: 'Открыть комнату', url: e.room_link}]]}); }
          if (starts <= now) continue;
          if (!Number(p.reminded_hour) && starts - now <= HOUR) { await set('reminded_hour'); await set('reminded_day'); out.push({to: p.tg, text: `⏰ Через час игра!\n\n${card(e, people.length)}\n\nЗаряди телефон и включи геолокацию.`}); }
          else if (!Number(p.reminded_day) && starts - now <= DAY && starts - now > 2 * HOUR && now - Number(p.at) > HOUR) { await set('reminded_day'); out.push({to: p.tg, text: `📣 Завтра игра — напоминаю:\n\n${card(e, people.length)}\n\nНе получается прийти? Отмени запись, чтобы место досталось другому.`, keyboard: signupButtons(e, 1)}); }
        }
      }
      return out;
    });
    for (const j of jobs) {
      if (j.announce) {
        const e = j.announce;
        await say(channel, `🏃 <b>Новая игра!</b>\n\n${card(e, j.taken)}`, [[{text: '✅ Записаться', url: `https://t.me/${username}?start=ev_${e.id}`}]])
          .catch(err => log.error('OTRYV bot: channel announcement failed (is the bot an admin of ' + channel + '?)', err.message));
      } else await tell(j.to, j.text, j.keyboard);
    }
  }

  async function poll() {
    while (!stopped) {
      try {
        const updates = await tg('getUpdates', {offset, timeout: 30, allowed_updates: ['message', 'callback_query']});
        for (const u of updates) {
          offset = u.update_id + 1;
          try { if (u.message) await onMessage(u.message); else if (u.callback_query) await onCallback(u.callback_query); }
          catch (e) { log.error('OTRYV bot: update failed', e.message); }
        }
      } catch (e) { if (!stopped) { log.error('OTRYV bot: polling failed', e.message); await new Promise(r => setTimeout(r, 5000)); } }
    }
  }

  return {
    async start() {
      const me = await tg('getMe'); username = me.username; setBotUsername(username);
      await tg('setMyCommands', {commands: [{command: 'games', description: 'Ближайшие игры'}, {command: 'my', description: 'Мои записи'}]}).catch(() => {});
      log.log('OTRYV bot: running as @' + username);
      void poll();
      timer = setInterval(() => tick().catch(e => log.error('OTRYV bot: reminders failed', e.message)), 60000); timer.unref();
      void tick().catch(() => {});
      return username;
    },
    stop() { stopped = true; clearInterval(timer); },
    // for tests
    onMessage, onCallback, tick,
  };
}
