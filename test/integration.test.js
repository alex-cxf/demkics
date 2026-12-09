// Вся цепочка без настоящих Steam/Telegram: от /start в Telegram до файла демки в чате.
// Подменяются: HTTP-ответы Steam Web API и Telegram (облачного и своего сервера Bot API); вход в Steam и Game Coordinator — заглушки.
// Демки раздаёт локальный HTTP-сервер в формате .dem.bz2, как серверы Valve.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const DICT = 'ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789';
const randomCode = (seed) => {
  let s = seed;
  const part = () => Array.from({ length: 5 }, () => DICT[(s = (s * 7919 + 104729) % 1000003) % DICT.length]).join('');
  return `CSGO-${part()}-${part()}-${part()}-${part()}-${part()}`;
};
const A = randomCode(11);
const B = randomCode(22);
const C = randomCode(33);

const API_KEY = '0123456789ABCDEF0123456789ABCDEF';
const AUTH_CODE = 'AB12-CD34E-FG56';
const MY_ID = '76561198000000005';

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cs2bot-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  TELEGRAM_BOT_TOKEN: '123456:TESTTOKENTESTTOKENTESTTOKENTESTTOKEN',
  TZ: 'Asia/Tashkent',
  TELEGRAM_API_ID: '1234567',
  TELEGRAM_API_HASH: '0123456789abcdef0123456789abcdef',
  TELEGRAM_LOCAL_API_URL: 'http://telegram-api:8081',
});

// ── Сервер демок ──
const demoReady = new Set();
const server = http.createServer((req, res) => {
  const id = path.basename(req.url).split('_')[0];
  if (!demoReady.has(id)) {
    res.writeHead(404).end();
    return;
  }
  const raw = Buffer.concat([Buffer.from('PBDEMS2\0\x01\x02\x03\x04\x2a\x0ade_inferno\x32\x04csgo', 'latin1'), Buffer.alloc(200_000, 7)]);
  res.writeHead(200).end(execFileSync('bzip2', ['-c'], { input: raw }));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

// ── Заглушки модулей ──
const { matchIdFromShareCode } = await import('../src/gc.js');
const idOf = (code) => matchIdFromShareCode(code);
const matchTimes = { [A]: 1765040000, [B]: 1765043000, [C]: Math.floor(Date.now() / 1000) - 600 };
const fakeMatch = (code) => ({
  matchid: idOf(code),
  matchtime: matchTimes[code],
  roundstatsall: [
    { reservation: { account_ids: [1, 2, 3, 4, 39734277, 6, 7, 8, 9, 10] }, b_switched_teams: true },
    {
      map: `http://127.0.0.1:${port}/730/${idOf(code)}_123.dem.bz2`,
      team_scores: [13, 9],
      kills: [0, 0, 0, 0, 20, 0, 0, 0, 0, 0],
      assists: [0, 0, 0, 0, 3, 0, 0, 0, 0, 0],
      deaths: [0, 0, 0, 0, 11, 0, 0, 0, 0, 0],
    },
  ],
});
const gcCalls = [];
mock.module(new URL('../src/gc.js', import.meta.url).href, {
  namedExports: {
    matchIdFromShareCode,
    fetchMatches: async (codes, { refreshToken, onNewRefreshToken }) => {
      gcCalls.push({ codes: [...codes], refreshToken });
      await onNewRefreshToken('steam-token-renewed');
      return new Map(codes.map((c) => [c, fakeMatch(c)]));
    },
  },
});

const steamLogins = [];
mock.module(new URL('../src/steamLogin.js', import.meta.url).href, {
  namedExports: {
    SteamLoginFailed: Error,
    loginWithPassword: async ({ username, password, askCode }) => {
      steamLogins.push({ username, password });
      const code = await askCode('gmail.com', false);
      if (code !== 'ABC12') throw new Error('wrong code');
      return { refreshToken: 'steam-token-1', csLicenseAdded: true };
    },
  },
});

// ── Подмена HTTP ──
const sent = []; // сообщения бота (текст и подписи к файлам)
const deleted = [];
const documents = []; // { name, size, caption, host }
const hosts = new Set();
let steamChain = { [A]: B };
let steamStatus = null;

const realFetch = globalThis.fetch;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  const host = u.hostname;
  if (host === 'api.telegram.org' || host === 'telegram-api') {
    hosts.add(host);
    const method = u.pathname.split('/').pop();
    const body = JSON.parse(opts.body || '{}');
    if (method === 'sendMessage') sent.push(body.text);
    if (method === 'deleteMessage') deleted.push(body.message_id);
    if (method === 'sendDocument') {
      const filePath = body.document.replace('file://', '');
      const { size } = await fsp.stat(filePath); // файл должен существовать в момент отправки
      documents.push({ name: path.basename(filePath), size, caption: body.caption, host });
      sent.push(body.caption);
    }
    if (method === 'getMe') return json({ ok: true, result: { username: 'test_bot' } });
    return json({ ok: true, result: { message_id: sent.length } });
  }
  if (host === 'api.steampowered.com') {
    if (u.pathname.includes('ResolveVanityURL')) {
      if (u.searchParams.get('key') !== API_KEY) return new Response('Forbidden', { status: 403 });
      return json({ response: { success: 1, steamid: u.searchParams.get('vanityurl') === 'me' ? MY_ID : '76561197960287930' } });
    }
    if (u.pathname.includes('GetPlayerSummaries')) return json({ response: { players: [{ personaname: 'Alex' }] } });
    if (steamStatus) return new Response(null, { status: steamStatus });
    const next = steamChain[u.searchParams.get('knowncode')];
    return next ? json({ result: { nextcode: next } }) : json({ result: { nextcode: 'n/a' } }, 202);
  }
  return realFetch(url, opts);
};

const { onMessage } = await import('../src/bot.js');
const { readState } = await import('../src/state.js');
const { runCheck } = await import('../src/worker.js');

let messageId = 100;
const userSays = (text, chatId = 42) => onMessage({ chat: { id: chatId, type: 'private' }, text, message_id: ++messageId, date: Math.floor(Date.now() / 1000) });
const lastSent = () => sent.at(-1) || '';
async function waitFor(predicate, what, ms = 10_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Не дождался: ${what}. Последнее сообщение бота: ${lastSent()}`);
}

after(async () => {
  server.close();
  globalThis.fetch = realFetch;
  await fsp.rm(tmp, { recursive: true, force: true });
});

test('настройка в Telegram от /start до первой демки файлом в чате', async () => {
  demoReady.add(idOf(A));
  demoReady.add(idOf(B));

  await userSays('/start');
  assert.equal((await readState()).chatId, '42', 'первый /start — владелец');
  assert.match(lastSent(), /Шаг 1 из 5/);

  await userSays('кто-то чужой', 777); // чужой чат игнорируется
  assert.match(lastSent(), /Шаг 1 из 5/);

  await userSays('не ключ');
  assert.match(lastSent(), /32 символ/);
  await userSays(API_KEY);
  assert.ok(deleted.includes(messageId), 'сообщение с ключом удалено');
  assert.match(lastSent(), /Шаг 2 из 5/);

  await userSays('https://steamcommunity.com/id/me');
  assert.ok(sent.some((t) => /Профиль: <b>Alex<\/b>/.test(t)));
  assert.match(lastSent(), /Шаг 3 из 5/);

  await userSays(AUTH_CODE);
  assert.ok(deleted.includes(messageId));
  assert.match(lastSent(), /Шаг 4 из 5/);

  await userSays(A);
  assert.match(lastSent(), /Шаг 5 из 5/);

  await userSays('my_bot_acc');
  assert.match(lastSent(), /пароль/);
  await userSays('secret pass');
  assert.ok(deleted.includes(messageId), 'сообщение с паролем удалено');
  await waitFor(() => /Steam отправил код/.test(lastSent()), 'запрос кода Steam Guard');
  assert.deepEqual(steamLogins.at(-1), { username: 'my_bot_acc', password: 'secret pass' });

  await userSays('abc12');
  await waitFor(() => documents.length === 2, 'две демки файлами', 15_000);
  assert.ok(sent.some((t) => /Бот-аккаунт вошёл в Steam/.test(t)));
  assert.ok(sent.some((t) => /Настройка завершена/.test(t)));
  const state = await readState();
  assert.ok(!JSON.stringify(state).includes('secret pass'), 'пароль не сохраняется');

  assert.ok(documents.every((d) => d.host === 'telegram-api'), 'файлы идут через свой сервер Bot API');
  assert.ok(documents.every((d) => /^2025-12-06_\d\d-\d\d_de_inferno_13-9_premier\.dem$/.test(d.name)), JSON.stringify(documents));
  assert.ok(documents.every((d) => d.size > 200_000), 'отправлена распакованная демка');
  assert.match(documents[0].caption, /Новый матч: de_inferno/);
  assert.match(documents[0].caption, /20 убийств \/ 3 помощи \/ 11 смертей/);
  assert.doesNotMatch(documents[0].caption, /Скачать демку/);

  const finalState = await readState();
  assert.equal(finalState.lastShareCode, B);
  assert.equal(finalState.steam.refreshToken, 'steam-token-renewed');
  await waitFor(async () => (await fsp.readdir(path.join(tmp, 'data', 'tmp'))).length === 0, 'удаление временных файлов');
});

test('нет новых матчей — не входит в Steam и молчит', async () => {
  const before = sent.length;
  const callsBefore = gcCalls.length;
  assert.match(await runCheck(), /Новых матчей нет/);
  assert.equal(sent.length, before);
  assert.equal(gcCalls.length, callsBefore);
});

test('демка ещё не готова — ждёт молча и забирает в следующий раз', async () => {
  steamChain = { [A]: B, [B]: C };
  const before = sent.length;
  assert.match(await runCheck(), /Ждут: 1/);
  assert.equal(sent.length, before);
  demoReady.add(idOf(C));
  assert.match(await runCheck(), /Прислано демок: 1/);
  assert.equal((await readState()).lastShareCode, C);
});

test('ошибка Steam — одно сообщение, без повторов; потом сбрасывается', async () => {
  steamStatus = 403;
  const before = sent.length;
  await runCheck();
  await runCheck();
  const warnings = sent.slice(before).filter((t) => t.startsWith('⚠️'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\/authcode/);
  steamStatus = null;
  await runCheck();
  assert.equal((await readState()).lastError, null);
});

test('/status и /check отвечают владельцу', async () => {
  await userSays('/status');
  assert.match(lastSent(), /Настройка: завершена/);
  assert.match(lastSent(), /файлом в Telegram/);
  assert.match(lastSent(), /пт, сб, вс/);
  await userSays('/check');
  assert.match(lastSent(), /Новых матчей нет/);
});

test('/botaccount посреди входа начинает вход заново, а не зависает', async () => {
  await userSays('/botaccount');
  assert.match(lastSent(), /Шаг 5 из 5/);
  await userSays('my_bot_acc');
  await userSays('first password');
  await waitFor(() => /Нужен код Steam Guard|Steam отправил код/.test(lastSent()), 'запрос кода');

  await userSays('/botaccount'); // передумали посреди входа
  await waitFor(() => /Шаг 5 из 5/.test(lastSent()), 'снова вопрос про логин');
  await userSays('my_bot_acc');
  await userSays('second password');
  await waitFor(() => /Steam отправил код/.test(lastSent()), 'новый запрос кода');
  assert.equal(steamLogins.at(-1).password, 'second password');
  await userSays('ABC12');
  await waitFor(() => sent.some((t, i) => i > sent.length - 6 && /Бот-аккаунт вошёл/.test(t)), 'успешный вход');
  await waitFor(() => /Новых матчей нет|Прислано/.test(lastSent()), 'проверка после настройки');
  assert.equal((await readState()).steam.refreshToken, 'steam-token-1');
});

test('без своего сервера Bot API присылает ссылку Valve вместо файла', async () => {
  const { config } = await import('../src/config.js');
  config.useLocalApi = false;
  try {
    const D = randomCode(44);
    matchTimes[D] = Math.floor(Date.now() / 1000) - 300;
    steamChain = { [A]: B, [B]: C, [C]: D };
    demoReady.add(idOf(D));
    const before = documents.length;
    assert.match(await runCheck(), /Прислано демок: 1/);
    assert.equal(documents.length, before, 'файл не отправлялся');
    const msg = lastSent();
    assert.match(msg, /Новый матч: de_inferno/);
    assert.match(msg, /Скачать демку/);
    assert.ok(msg.includes(`/730/${idOf(D)}_123.dem.bz2`), 'ссылка на демку Valve');
  } finally {
    config.useLocalApi = true;
  }
});

test('/last присылает демку последнего матча ещё раз', async () => {
  const before = documents.length;
  await userSays('/last');
  await waitFor(() => /Готово/.test(lastSent()), 'ответ на /last');
  assert.equal(documents.length, before + 1);
  assert.match(documents.at(-1).name, /de_inferno/);
});

test('матч без демки не задерживает следующие; через 2 дня бот его пропускает', async () => {
  const D = Object.keys(matchTimes).at(-1);
  const E = randomCode(55);
  const F = randomCode(66);
  matchTimes[E] = Math.floor(Date.now() / 1000) - 7200;
  matchTimes[F] = Math.floor(Date.now() / 1000) - 3600;
  steamChain = { ...steamChain, [D]: E, [E]: F };
  demoReady.add(idOf(F)); // E у Valve так и не появляется

  const before = documents.length;
  const reply = await runCheck();
  assert.match(reply, /Прислано демок: 1/);
  assert.match(reply, /Ждут: 1/);
  assert.match(reply, /демки пока нет на сервере Valve/);
  assert.equal(documents.length, before + 1, 'F отправлен, хотя E перед ним завис');
  let state = await readState();
  assert.deepEqual(state.pending.map((p) => p.code), [E]);
  assert.equal(state.lastShareCode, F, 'цепочка идёт дальше');

  // Прошло больше 2 дней — E пропускаем с сообщением и ссылкой Valve.
  state.pending[0].firstSeenAt = Date.now() - 3 * 24 * 3600 * 1000;
  const reply2 = await runCheck();
  assert.match(reply2, /Новых готовых демок нет/);
  assert.ok(sent.some((t) => /Не получилось забрать демку матча/.test(t) && /ссылка Valve/.test(t)));
  state = await readState();
  assert.equal(state.pending.length, 0);
  assert.match(await runCheck(), /Новых матчей нет/, 'E больше не всплывает');
});
