import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {eventsCommand, setBotControl} from '../server/events.mjs';
import {createBot} from '../server/bot.mjs';
import {adapter} from '../server/adapter.mjs';
const ADMIN = 'test-admin-key-0123456789'; process.env.OTRYV_ADMIN_KEY = ADMIN;
const mig = n => readFileSync(new URL('../netlify/database/migrations/' + n, import.meta.url), 'utf8');
const schema = mig('20261231090000_events.sql') + mig('20261231120000_settings.sql');

function fixture() {
  const db = new DatabaseSync(':memory:'); db.exec(schema);
  const a = adapter({async query(q, args) {
    const ordered = []; q = q.replace(/\$(\d+)/g, (_, n) => { ordered.push(args[n - 1]); return '?'; }).replace(/ FOR UPDATE/g, '');
    const st = db.prepare(q);
    if (/^SELECT/i.test(q)) return {rows: st.all(...ordered), rowCount: 0};
    return {rows: [], rowCount: st.run(...ordered).changes};
  }});
  const call = async (action, body, status = 200, query = '') => {
    const req = new Request('https://test.example/api/' + action + query, body ? {method: 'POST', headers: {'Content-Type': 'application/json', Origin: 'https://test.example'}, body: JSON.stringify(body)} : {});
    const res = await eventsCommand(req, a); const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data)); return data;
  };
  // Fake Telegram: records what the bot sends.
  const sent = [];
  const fetchImpl = async (url, init) => {
    const method = url.split('/').pop(), body = JSON.parse(init.body);
    sent.push({method, ...body});
    const result = method === 'getMe' ? {username: 'otryv_test_bot'} : method === 'getUpdates' ? [] : {};
    return new Response(JSON.stringify({ok: true, result}));
  };
  const bot = createBot({token: 'x', withDb: fn => fn(a), fetchImpl, log: {log() {}, error() {}}});
  return {db, call, bot, sent};
}
const soon = h => Date.now() + h * 3600000;
const msg = (from, text) => ({chat: {id: from, type: 'private'}, from: {id: from, first_name: 'Игрок' + from}, text});
const press = (from, data) => ({id: 'q' + Math.random(), from: {id: from, first_name: 'Игрок' + from}, data, message: {chat: {id: from, type: 'private'}, message_id: 1}});

test('only the organiser creates games; anyone can list them', async () => {
  const {call} = fixture();
  await call('event-create', {key: 'wrong', place: 'Парк', starts: soon(48), duration: 60, capacity: 10}, 403);
  await call('event-create', {key: ADMIN, place: 'Парк', starts: soon(0.05), duration: 60, capacity: 10}, 400);
  await call('event-create', {key: ADMIN, place: 'Парк', starts: soon(48), duration: 60, capacity: 50}, 400);
  const {event} = await call('event-create', {key: ADMIN, title: 'Казаки <b>', place: 'Парк Победы', starts: soon(48), duration: 60, capacity: 10});
  assert.match(event.id, /^[a-f0-9]{12}$/);
  const list = await call('events');
  assert.equal(list.events.length, 1); assert.equal(list.events[0].taken, 0); assert.equal(list.channel, 'otryvgame');
  await call('event-people', {key: 'wrong', id: event.id}, 403);
  // Only room links of this site are sent out.
  await call('event-update', {key: ADMIN, id: event.id, roomLink: 'https://evil.example/play#room=' + 'a'.repeat(32)}, 400);
  const ok = await call('event-update', {key: ADMIN, id: event.id, roomLink: 'https://test.example/play#room=' + 'a'.repeat(32)});
  assert.equal(ok.event.roomOpen, true);
});

test('bot: sign up, waiting list, cancel promotes the next person', async () => {
  const {call, bot, sent} = fixture();
  const {event} = await call('event-create', {key: ADMIN, place: 'Парк Победы', starts: soon(48), duration: 60, capacity: 2});
  await bot.onMessage(msg(1, '/start ev_' + event.id));
  const shown = sent.at(-1); assert.equal(shown.method, 'sendMessage'); assert.match(shown.text, /Свободно 2 места из 2/);
  assert.equal(shown.reply_markup.inline_keyboard[0][0].callback_data, 'join:' + event.id);
  for (const id of [1, 2, 3]) await bot.onCallback(press(id, 'join:' + event.id));
  await bot.onCallback(press(1, 'join:' + event.id)); // double tap does nothing
  let people = await call('event-people', {key: ADMIN, id: event.id});
  assert.deepEqual(people.people.map(p => p.name), ['Игрок1', 'Игрок2', 'Игрок3']);
  assert.equal((await call('events')).events[0].waiting, 1);
  assert.match(sent.filter(s => s.method === 'editMessageText').at(-1).text, /лист ожидания/);
  sent.length = 0;
  await bot.onCallback(press(2, 'leave:' + event.id));
  const promo = sent.find(s => s.method === 'sendMessage' && s.chat_id === 3);
  assert.ok(promo, 'third person is told a place freed up'); assert.match(promo.text, /ты в игре/);
  people = await call('event-people', {key: ADMIN, id: event.id});
  assert.deepEqual(people.people.map(p => p.name), ['Игрок1', 'Игрок3']);
});

test('bot: announcement, reminders, room link and cancellation are each sent once', async () => {
  const {call, bot, sent, db} = fixture();
  await bot.start(); bot.stop();
  const {event} = await call('event-create', {key: ADMIN, place: 'Парк Победы', starts: soon(48), duration: 60, capacity: 2});
  await bot.tick();
  const ann = sent.filter(s => s.chat_id === '@otryvgame');
  assert.equal(ann.length, 1); assert.equal(ann[0].reply_markup.inline_keyboard[0][0].url, `https://t.me/otryv_test_bot?start=ev_${event.id}`);
  for (const id of [7, 6, 8]) await bot.onCallback(press(id, 'join:' + event.id));
  await bot.onCallback(press(6, 'leave:' + event.id)); // 8 moves up from the waiting list, then 9 waits
  await bot.onCallback(press(9, 'join:' + event.id));
  db.prepare('UPDATE signups SET at=at-7200000').run();
  // Day before: only the person with a place is reminded.
  db.prepare('UPDATE events SET starts=?').run(soon(20)); sent.length = 0;
  await bot.tick(); await bot.tick();
  assert.deepEqual(sent.filter(s => s.method === 'sendMessage').map(s => s.chat_id), [7, 8]);
  assert.match(sent[0].text, /Завтра игра/);
  db.prepare('UPDATE events SET starts=?').run(soon(0.9)); sent.length = 0;
  await call('event-update', {key: ADMIN, id: event.id, roomLink: 'https://test.example/play#room=' + 'b'.repeat(32)});
  await bot.tick(); await bot.tick();
  const texts = sent.filter(s => s.method === 'sendMessage');
  assert.equal(texts.length, 4); assert.ok(texts.every(s => s.chat_id === 7 || s.chat_id === 8));
  assert.ok(texts.some(s => /Комната игры открыта/.test(s.text) && s.reply_markup.inline_keyboard[0][0].url.endsWith('b'.repeat(32))));
  assert.ok(texts.some(s => /Через час/.test(s.text)));
  sent.length = 0;
  await call('event-update', {key: ADMIN, id: event.id, cancel: true});
  await bot.tick(); await bot.tick();
  assert.deepEqual(sent.filter(s => s.method === 'sendMessage').map(s => s.chat_id).sort(), [7, 8, 9]);
  assert.equal((await call('events')).events.length, 0);
});

test('bot ignores groups and unknown games', async () => {
  const {bot, sent} = fixture();
  await bot.onMessage({chat: {id: -5, type: 'group'}, text: '/start'});
  assert.equal(sent.length, 0);
  await bot.onMessage(msg(1, '/start ev_000000000000'));
  assert.match(sent.at(-1).text, /не найдена/);
});

test('organiser connects the bot from the site; the token is checked and never shown', async () => {
  const {call, db} = fixture();
  const started = [];
  setBotControl({async check(t) { if (!t.startsWith('123456')) throw new Error('no'); return 'otryv_real_bot'; }, start: t => started.push(t)});
  const good = '1234567890:' + 'A'.repeat(35);
  await call('bot-token', {key: 'wrong', token: good}, 403);
  await call('bot-token', {key: ADMIN, token: 'hello'}, 400);
  await call('bot-token', {key: ADMIN, token: '9999999999:' + 'B'.repeat(35)}, 400);
  assert.equal(started.length, 0);
  assert.deepEqual(await call('bot-token', {key: ADMIN, token: good}), {bot: 'otryv_real_bot'});
  assert.deepEqual(started, [good]);
  assert.equal(db.prepare('SELECT value FROM settings').get().value, good);
  const list = await call('events');
  assert.equal(list.bot, 'otryv_real_bot'); assert.ok(!JSON.stringify(list).includes(good));
  await call('bot-token', {key: ADMIN, token: good}); // replacing works
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM settings').get().n, 1);
});
