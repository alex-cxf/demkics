// Проверка всей цепочки без настоящих Steam/Telegram/Google:
// Steam Web API и Telegram подменяются, Game Coordinator — заглушка, rclone — скрипт-заглушка,
// демки раздаёт локальный HTTP-сервер в формате .dem.bz2, как у Valve.
import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cs2bot-'));
const dataDir = path.join(tmp, 'data');
const fakeDrive = path.join(tmp, 'drive');
const binDir = path.join(tmp, 'bin');
await fsp.mkdir(binDir, { recursive: true });
await fsp.mkdir(fakeDrive, { recursive: true });

// Заглушка rclone: копирует файл в папку fakeDrive и отвечает как настоящий rclone.
await fsp.writeFile(
  path.join(binDir, 'rclone'),
  `#!/usr/bin/env bash
set -e
cmd="$1"; shift
strip() { echo "\${1#*:}"; }
case "$cmd" in
  copyto) dst="$FAKE_DRIVE/$(strip "$2")"; mkdir -p "$(dirname "$dst")"; cp "$1" "$dst" ;;
  lsjson) p="$(strip "$2")"; echo "{\\"Path\\":\\"$(basename "$p")\\",\\"ID\\":\\"ID_$(basename "$p" .dem)\\"}" ;;
  link) echo "https://drive.example/$(basename "$(strip "$1")")" ;;
  mkdir) mkdir -p "$FAKE_DRIVE/$(strip "$1")" ;;
  about) echo '{"free":5000000000000}' ;;
  *) echo "unknown $cmd" >&2; exit 1 ;;
esac
`,
  { mode: 0o755 },
);

// Демки: .dem.bz2, в заголовке — название карты.
const demoReady = new Set();
const server = http.createServer((req, res) => {
  const id = path.basename(req.url).split('_')[0];
  if (!demoReady.has(id)) {
    res.writeHead(404).end();
    return;
  }
  const raw = Buffer.concat([Buffer.from('PBDEMS2\0\x01\x02\x03\x04\x2a\x0ade_inferno\x32\x04csgo', 'latin1'), Buffer.alloc(200_000, 7)]);
  const compressed = execFileSync('bzip2', ['-c'], { input: raw });
  res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(compressed);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

Object.assign(process.env, {
  DATA_DIR: dataDir,
  PATH: `${binDir}:${process.env.PATH}`,
  FAKE_DRIVE: fakeDrive,
  STEAM_API_KEY: 'KEY',
  MY_STEAM_ID64: '76561198000000005',
  MY_AUTH_CODE: 'AAAA-AAAAA-AAAA',
  FIRST_SHARE_CODE: A,
  TELEGRAM_BOT_TOKEN: 'TOKEN',
  TELEGRAM_CHAT_ID: '42',
  RCLONE_REMOTE: 'gdrive',
  DRIVE_FOLDER: 'CS2 Demos',
  DRIVE_LINK_MODE: 'private',
  TZ: 'Asia/Tashkent',
});

const { matchIdFromShareCode } = await import('../src/gc.js');
const idOf = (code) => matchIdFromShareCode(code);
const matchTimes = { [A]: 1765040000, [B]: 1765043000, [C]: Math.floor(Date.now() / 1000) - 600 };

function fakeMatch(code) {
  const matchId = idOf(code);
  return {
    matchid: matchId,
    matchtime: matchTimes[code],
    roundstatsall: [
      { reservation: { account_ids: [1, 2, 3, 4, 39734277, 6, 7, 8, 9, 10] }, b_switched_teams: true },
      {
        map: `http://127.0.0.1:${port}/730/${matchId}_123.dem.bz2`,
        team_scores: [13, 9],
        kills: [0, 0, 0, 0, 20, 0, 0, 0, 0, 0],
        assists: [0, 0, 0, 0, 3, 0, 0, 0, 0, 0],
        deaths: [0, 0, 0, 0, 11, 0, 0, 0, 0, 0],
      },
    ],
  };
}

const gcCalls = [];
mock.module(new URL('../src/gc.js', import.meta.url).href, {
  namedExports: {
    matchIdFromShareCode,
    fetchMatches: async (codes, { onNewRefreshToken }) => {
      gcCalls.push([...codes]);
      await onNewRefreshToken('renewed-token');
      return new Map(codes.map((c) => [c, fakeMatch(c)]));
    },
  },
});

// Сценарий Steam Web API: что вернуть на knowncode.
let steamChain = {};
let steamStatus = null;
const telegram = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = new URL(String(url));
  if (u.hostname === 'api.steampowered.com') {
    if (steamStatus) return new Response(null, { status: steamStatus });
    const next = steamChain[u.searchParams.get('knowncode')];
    return next
      ? new Response(JSON.stringify({ result: { nextcode: next } }), { status: 200 })
      : new Response(JSON.stringify({ result: { nextcode: 'n/a' } }), { status: 202 });
  }
  if (u.hostname === 'api.telegram.org') {
    telegram.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
  }
  return realFetch(url, opts);
};

const { writeState, readState } = await import('../src/state.js');
const { runCheck } = await import('../src/worker.js');

before(async () => {
  await writeState({ lastShareCode: null, refreshToken: 'token-from-login', processed: [], lastError: null });
});
after(async () => {
  server.close();
  globalThis.fetch = realFetch;
  await fsp.rm(tmp, { recursive: true, force: true });
});

test('первый запуск: загружает матч из FIRST_SHARE_CODE и следующий', async () => {
  steamChain = { [A]: B };
  demoReady.add(idOf(A));
  demoReady.add(idOf(B));
  const result = await runCheck();
  assert.match(result, /Загружено матчей: 2/);
  assert.deepEqual(gcCalls.at(-1), [A, B]);

  const files = await fsp.readdir(path.join(fakeDrive, 'CS2 Demos'));
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => /^2025-12-06_\d\d-\d\d_de_inferno_13-9_premier\.dem$/.test(f)), files.join());
  const size = fs.statSync(path.join(fakeDrive, 'CS2 Demos', files[0])).size;
  assert.ok(size > 200_000, 'демка распакована из bz2');

  const matchMessages = telegram.filter((m) => m.text.includes('Новый матч'));
  assert.equal(matchMessages.length, 2);
  assert.match(matchMessages[0].text, /de_inferno/);
  assert.match(matchMessages[0].text, /20 убийств \/ 3 помощи \/ 11 смертей/);
  assert.match(matchMessages[0].text, /drive\.google\.com\/file\/d\/ID_/);
  assert.equal(matchMessages[0].chat_id, '42');

  const state = await readState();
  assert.equal(state.lastShareCode, B);
  assert.equal(state.refreshToken, 'renewed-token');
  assert.equal(state.processed.length, 2);
  assert.deepEqual(await fsp.readdir(path.join(dataDir, 'tmp')), [], 'временные файлы удалены');
});

test('нет новых матчей — ничего не делает', async () => {
  const before = telegram.length;
  const callsBefore = gcCalls.length;
  assert.match(await runCheck(), /Новых матчей нет/);
  assert.equal(telegram.length, before);
  assert.equal(gcCalls.length, callsBefore, 'в Steam без нужды не входит');
});

test('демка ещё не готова — тихо ждёт и забирает в следующий раз', async () => {
  steamChain = { [A]: B, [B]: C };
  const before = telegram.length;
  assert.match(await runCheck(), /Ещё 1/);
  assert.equal(telegram.length, before, 'не спамит в Telegram');
  assert.equal((await readState()).lastShareCode, B);

  demoReady.add(idOf(C));
  assert.match(await runCheck(), /Загружено матчей: 1/);
  assert.equal((await readState()).lastShareCode, C);
  assert.equal((await fsp.readdir(path.join(fakeDrive, 'CS2 Demos'))).length, 3);
});

test('ошибка Steam: одно сообщение в Telegram, без повторов', async () => {
  steamStatus = 403;
  const before = telegram.length;
  await runCheck();
  await runCheck();
  await runCheck();
  const warnings = telegram.slice(before).filter((m) => m.text.startsWith('⚠️'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].text, /MY_AUTH_CODE/);

  steamStatus = null;
  await runCheck();
  assert.equal((await readState()).lastError, null, 'ошибка сброшена, когда всё заработало');
});
