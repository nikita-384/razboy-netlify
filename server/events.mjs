// Open games people sign up for: the site lists them, the organiser (admin key) creates them,
// and the Telegram bot (server/bot.mjs) takes the sign-ups. Shared queries live here.
import {randomBytes} from 'node:crypto';
import {isAdmin} from './places.mjs';

const headers = {'Cache-Control': 'no-store'};
const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {...headers, 'Content-Type': 'application/json; charset=utf-8'}});
const fail = (message, status = 400) => json({error: message}, status);
const one = (db, sql, ...a) => db.prepare(sql).bind(...a).first();
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
const run = (db, sql, ...a) => db.prepare(sql).bind(...a).run();

export const DURATIONS = [15, 30, 45, 60, 90, 120];
export const ID = /^[a-f0-9]{12}$/;
// A game stays listed for 3 hours after its start, so late visitors still see it.
export const LISTED_AFTER_START = 3 * 3600000;

// The bot learns its own @username from Telegram when it starts; until then the site shows no sign-up button.
let botUsername = null, botControl = null;
// The server registers how to check a token with Telegram and (re)start the bot with it.
export function setBotControl(c) { botControl = c; }
export const TOKEN = /^[0-9]{5,15}:[A-Za-z0-9_-]{30,50}$/;
export function setBotUsername(name) { botUsername = /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name || '') ? name : null; }
export const botInfo = () => {
  const ch = process.env.TELEGRAM_CHANNEL || '@otryvgame';
  return {bot: botUsername, channel: /^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(ch) ? ch.slice(1) : null};
};

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function publicEvent(e, taken) {
  return {id: e.id, title: e.title, place: e.place, address: e.address, starts: Number(e.starts), duration: Number(e.duration),
    capacity: Number(e.capacity), taken: Math.min(Number(taken), Number(e.capacity)), waiting: Math.max(0, Number(taken) - Number(e.capacity)),
    note: e.note, canceled: !!Number(e.canceled), roomOpen: !!e.room_link};
}

export async function getEvent(db, id) { return ID.test(id || '') ? one(db, 'SELECT * FROM events WHERE id=?', id) : null; }
export async function countSignups(db, id) { return Number((await one(db, 'SELECT COUNT(*) AS n FROM signups WHERE event=?', id)).n); }
// Place in line, 1-based, or 0 when not signed up.
export async function placeInLine(db, id, tg) {
  const me = await one(db, 'SELECT at FROM signups WHERE event=? AND tg=?', id, tg);
  if (!me) return 0;
  const before = await one(db, 'SELECT COUNT(*) AS n FROM signups WHERE event=? AND (at<? OR (at=? AND tg<?))', id, me.at, me.at, tg);
  return Number(before.n) + 1;
}
export async function upcoming(db, now = Date.now()) {
  return all(db, 'SELECT * FROM events WHERE canceled=0 AND starts>? ORDER BY starts LIMIT 30', now - LISTED_AFTER_START);
}

export async function eventsCommand(req, db) {
  const u = new URL(req.url), action = u.pathname.split('/').pop();
  if (req.headers.get('origin') && req.headers.get('origin') !== u.origin) return fail('Неверный источник запроса.', 403);
  if (u.protocol !== 'https:') return fail('Требуется HTTPS.', 403);
  const now = Date.now();
  if (action === 'events' && req.method === 'GET') {
    const id = u.searchParams.get('id');
    const rows = id ? [await getEvent(db, id)].filter(Boolean) : await upcoming(db, now);
    const events = [];
    for (const e of rows) events.push(publicEvent(e, await countSignups(db, e.id)));
    return json({...botInfo(), events});
  }
  if (req.method !== 'POST') return fail('Метод не поддерживается.', 405);
  let b; try { b = await req.json(); } catch { return fail('Неверный запрос.'); }
  if (!b || typeof b !== 'object') return fail('Неверный запрос.');
  if (!isAdmin(b.key)) return fail('Создавать и менять игры может только организатор.', 403);

  if (action === 'bot-token') {
    const token = String(b.token || '').trim();
    if (!TOKEN.test(token)) return fail('Это не похоже на токен бота. Скопируйте его целиком в @BotFather: бот → API Token.');
    if (!botControl) return fail('Бот на этом сервере недоступен.', 503);
    let name;
    try { name = await botControl.check(token); } catch { return fail('Telegram не принял этот токен. Проверьте, что скопировали его целиком, или выпустите новый в @BotFather.'); }
    await run(db, 'INSERT INTO settings(name,value,updated) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated=excluded.updated', 'telegram_bot_token', token, now);
    setBotUsername(name); botControl.start(token);
    return json({bot: name});
  }
  if (action === 'event-create') {
    const title = clean(b.title, 60) || 'Казаки-разбойники', place = clean(b.place, 80), address = clean(b.address, 120), note = clean(b.note, 300);
    const starts = Number(b.starts), duration = Number(b.duration), capacity = Number(b.capacity);
    if (place.length < 2) return fail('Укажите парк или набережную, где пройдёт игра.');
    if (!Number.isInteger(starts) || starts < now + 10 * 60000 || starts > now + 90 * 86400000) return fail('Время игры — не раньше чем через 10 минут и не позже чем через 90 дней.');
    if (!DURATIONS.includes(duration)) return fail('Неверная продолжительность.');
    if (!Number.isInteger(capacity) || capacity < 2 || capacity > 20) return fail('Мест — от 2 до 20.');
    const id = randomBytes(6).toString('hex');
    await run(db, 'INSERT INTO events(id,title,place,address,starts,duration,capacity,note,created) VALUES(?,?,?,?,?,?,?,?,?)', id, title, place, address, starts, duration, capacity, note, now);
    return json({event: publicEvent(await getEvent(db, id), 0)});
  }
  const e = await getEvent(db, b.id);
  if (!e) return fail('Игра не найдена.', 404);
  if (action === 'event-update') {
    if (b.cancel === true) await run(db, 'UPDATE events SET canceled=1 WHERE id=?', e.id);
    if (b.roomLink !== undefined) {
      const link = String(b.roomLink || '').trim();
      // Only a room of this game site: the bot sends it to everyone who signed up.
      const ok = link === '' || new RegExp('^' + u.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/play#room=[a-f0-9]{32}$').test(link);
      if (!ok) return fail('Вставьте ссылку на комнату этой игры — она начинается с ' + u.origin + '/play#room=');
      await run(db, 'UPDATE events SET room_link=? WHERE id=?', link || null, e.id);
      if (link) await run(db, 'UPDATE signups SET link_sent=0 WHERE event=?', e.id);
    }
    const fresh = await getEvent(db, e.id);
    return json({event: publicEvent(fresh, await countSignups(db, e.id))});
  }
  if (action === 'event-people') {
    const people = await all(db, 'SELECT name,at FROM signups WHERE event=? ORDER BY at,tg', e.id);
    return json({capacity: Number(e.capacity), people: people.map((p, i) => ({name: p.name, place: i + 1, at: Number(p.at)}))});
  }
  return fail('Действие не найдено.', 404);
}
