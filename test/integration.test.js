// Вся цепочка без настоящих Steam/Telegram/Google: от /start в Telegram до ссылки на демку.
// Подменяются: HTTP-ответы Steam Web API, Telegram и Google; вход в Steam и Game Coordinator — заглушки.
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
const CLIENT_ID = '123456789012-abcdefghijk.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-abcdefghijklmnopqrstuvwxyz';

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cs2bot-'));
Object.assign(process.env, {
  DATA_DIR: path.join(tmp, 'data'),
  TELEGRAM_BOT_TOKEN: '123456:TESTTOKENTESTTOKENTESTTOKENTESTTOKEN',
  TZ: 'Asia/Tashkent',
  DRIVE_FOLDER: 'CS2 Demos',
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
const sent = []; // сообщения бота
const deleted = [];
const driveFiles = new Map(); // id → { name, parents, size }
let steamChain = { [A]: B };
let steamStatus = null;
let devicePolls = 0;
let uploadSession = null;

const realFetch = globalThis.fetch;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  const host = u.hostname;
  if (host === 'api.telegram.org') {
    const method = u.pathname.split('/').pop();
    const body = JSON.parse(opts.body || '{}');
    if (method === 'sendMessage') sent.push(body.text);
    if (method === 'deleteMessage') deleted.push(body.message_id);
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
  if (host === 'oauth2.googleapis.com') {
    const p = new URLSearchParams(opts.body);
    if (u.pathname === '/device/code') {
      return json({ device_code: 'DEV', user_code: 'WXYZ-ABCD', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 1 });
    }
    if (p.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
      devicePolls += 1;
      return devicePolls < 2 ? json({ error: 'authorization_pending' }, 428) : json({ access_token: 'at', refresh_token: 'google-rt', expires_in: 3600 });
    }
    if (p.get('grant_type') === 'refresh_token') return json({ access_token: 'access-1', expires_in: 3600 });
  }
  if (host === 'www.googleapis.com') {
    assert.equal(opts.headers?.authorization ?? 'Bearer access-1', 'Bearer access-1');
    if (u.pathname === '/drive/v3/about') return json({ storageQuota: { limit: String(5 * 1024 ** 4), usage: String(1024 ** 4) } });
    if (u.pathname === '/drive/v3/files' && (opts.method || 'GET') === 'GET') return json({ files: [] });
    if (u.pathname === '/drive/v3/files' && opts.method === 'POST') {
      const meta = JSON.parse(opts.body);
      driveFiles.set('FOLDER1', { name: meta.name, folder: true });
      return json({ id: 'FOLDER1' });
    }
    if (u.pathname.startsWith('/drive/v3/files/')) return json({ id: 'FOLDER1', trashed: false });
    if (u.pathname === '/upload/drive/v3/files') {
      const meta = JSON.parse(opts.body);
      uploadSession = { meta, size: Number(opts.headers['x-upload-content-length']), got: 0 };
      return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/session/1' } });
    }
    if (u.pathname === '/upload/session/1') {
      const range = opts.headers['content-range'];
      const m = range.match(/bytes (\d+)-(\d+)\/(\d+)/);
      if (m) uploadSession.got = Number(m[2]) + 1;
      if (uploadSession.got < uploadSession.size) {
        return new Response(null, { status: 308, headers: { range: `bytes=0-${uploadSession.got - 1}` } });
      }
      const id = `FILE${driveFiles.size}`;
      driveFiles.set(id, { name: uploadSession.meta.name, parents: uploadSession.meta.parents, size: uploadSession.size });
      return json({ id, webViewLink: `https://drive.google.com/file/d/${id}/view?usp=drivesdk` });
    }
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

test('настройка в Telegram от /start до первой демки на Диске', async () => {
  demoReady.add(idOf(A));
  demoReady.add(idOf(B));

  await userSays('/start');
  assert.equal((await readState()).chatId, '42', 'первый /start — владелец');
  assert.match(lastSent(), /Шаг 1 из 6/);

  await userSays('кто-то чужой', 777); // чужой чат игнорируется
  assert.match(lastSent(), /Шаг 1 из 6/);

  await userSays('не ключ');
  assert.match(lastSent(), /32 символ/);
  await userSays(API_KEY);
  assert.ok(deleted.includes(messageId), 'сообщение с ключом удалено');
  assert.match(lastSent(), /Шаг 2 из 6/);

  await userSays('https://steamcommunity.com/id/me');
  assert.ok(sent.some((t) => /Профиль: <b>Alex<\/b>/.test(t)));
  assert.match(lastSent(), /Шаг 3 из 6/);

  await userSays(AUTH_CODE);
  assert.ok(deleted.includes(messageId));
  assert.match(lastSent(), /Шаг 4 из 6/);

  await userSays(A);
  assert.match(lastSent(), /Шаг 5 из 6/);

  await userSays('my_bot_acc');
  assert.match(lastSent(), /пароль/);
  await userSays('secret pass');
  assert.ok(deleted.includes(messageId), 'сообщение с паролем удалено');
  await waitFor(() => /Steam отправил код/.test(lastSent()), 'запрос кода Steam Guard');
  assert.deepEqual(steamLogins.at(-1), { username: 'my_bot_acc', password: 'secret pass' });

  await userSays('abc12');
  await waitFor(() => /Шаг 6 из 6/.test(lastSent()), 'шаг Google');
  assert.ok(sent.some((t) => /Бот-аккаунт вошёл в Steam/.test(t)));
  const state = await readState();
  assert.equal(state.steam.refreshToken, 'steam-token-1');
  assert.ok(!JSON.stringify(state).includes('secret pass'), 'пароль не сохраняется');

  await userSays(`${CLIENT_ID}\n${CLIENT_SECRET}`);
  await waitFor(() => sent.some((t) => /WXYZ-ABCD/.test(t)), 'код для google.com/device');
  await waitFor(() => sent.filter((t) => /Новый матч/.test(t)).length === 2, 'две демки', 15_000);

  assert.ok(sent.some((t) => /Google Диск подключён/.test(t) && /4\.00 ТБ/.test(t)));
  assert.ok(sent.some((t) => /Настройка завершена/.test(t)));
  const files = [...driveFiles.values()].filter((f) => !f.folder);
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => /^2025-12-06_\d\d-\d\d_de_inferno_13-9_premier\.dem$/.test(f.name) && f.parents[0] === 'FOLDER1'), JSON.stringify(files));
  assert.ok(files.every((f) => f.size > 200_000), 'загружена распакованная демка');
  const msg = sent.find((t) => /Новый матч/.test(t));
  assert.match(msg, /20 убийств \/ 3 помощи \/ 11 смертей/);
  assert.match(msg, /drive\.google\.com\/file\/d\/FILE/);

  const finalState = await readState();
  assert.equal(finalState.lastShareCode, B);
  assert.equal(finalState.steam.refreshToken, 'steam-token-renewed');
  assert.equal(finalState.google.refreshToken, 'google-rt');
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
  assert.match(await runCheck(), /Ещё 1/);
  assert.equal(sent.length, before);
  demoReady.add(idOf(C));
  assert.match(await runCheck(), /Загружено матчей: 1/);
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
  assert.match(lastSent(), /пт, сб, вс/);
  await userSays('/check');
  assert.match(lastSent(), /Новых матчей нет/);
});

test('загрузка большого файла частями с обрывом связи', async () => {
  const { uploadFile, resetGoogleCacheForTests } = await import('../src/googleDrive.js');
  resetGoogleCacheForTests();
  const big = path.join(tmp, 'big.dem');
  await fsp.writeFile(big, Buffer.alloc(70 * 1024 * 1024, 1));
  let failOnce = true;
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).includes('/upload/session/1') && failOnce && /bytes 33554432-/.test(opts.headers?.['content-range'] || '')) {
      failOnce = false;
      throw new Error('ECONNRESET');
    }
    return inner(url, opts);
  };
  try {
    const result = await uploadFile(big, 'big.dem');
    assert.match(result.link, /drive\.google\.com/);
    assert.equal(driveFiles.get(result.id).size, 70 * 1024 * 1024);
  } finally {
    globalThis.fetch = inner;
  }
});

test('/botaccount посреди входа начинает вход заново, а не зависает', async () => {
  await userSays('/botaccount');
  assert.match(lastSent(), /Шаг 5 из 6/);
  await userSays('my_bot_acc');
  await userSays('first password');
  await waitFor(() => /Нужен код Steam Guard|Steam отправил код/.test(lastSent()), 'запрос кода');

  await userSays('/botaccount'); // передумали посреди входа
  await waitFor(() => /Шаг 5 из 6/.test(lastSent()), 'снова вопрос про логин');
  await userSays('my_bot_acc');
  await userSays('second password');
  await waitFor(() => /Steam отправил код/.test(lastSent()), 'новый запрос кода');
  assert.equal(steamLogins.at(-1).password, 'second password');
  await userSays('ABC12');
  await waitFor(() => sent.some((t, i) => i > sent.length - 6 && /Бот-аккаунт вошёл/.test(t)), 'успешный вход');
  await waitFor(() => /Новых матчей нет|Загружено/.test(lastSent()), 'проверка после настройки');
  assert.equal((await readState()).steam.refreshToken, 'steam-token-1');
});
