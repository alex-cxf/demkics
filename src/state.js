// Всё, что бот узнал при настройке и в работе, хранится в /data/state.json.
// Один общий объект на весь процесс — так мастер настройки и проверка матчей не затирают изменения друг друга.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const MAX_PROCESSED = 500;

function emptyState() {
  return {
    chatId: null, // владелец бота в Telegram (кто первым нажал /start)
    steam: {
      apiKey: null,
      steamId: null,
      authCode: null,
      firstShareCode: null,
      botUsername: null,
      refreshToken: null, // вход бот-аккаунта (пароль не храним)
    },
    google: {
      clientId: null,
      clientSecret: null,
      refreshToken: null,
      folderId: null,
    },
    lastShareCode: null,
    processed: [],
    lastCheckAt: null,
    lastUploadAt: null,
    lastError: null,
  };
}

let cached = null;
let writing = Promise.resolve();

export async function readState(file = config.stateFile) {
  if (cached) return cached;
  let loaded = {};
  try {
    loaded = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`Не удалось прочитать ${file}: ${err.message}`);
  }
  const base = emptyState();
  cached = {
    ...base,
    ...loaded,
    steam: { ...base.steam, ...(loaded.steam || {}) },
    google: { ...base.google, ...(loaded.google || {}) },
    processed: Array.isArray(loaded.processed) ? loaded.processed : [],
  };
  return cached;
}

export function writeState(state = cached, file = config.stateFile) {
  if (state.processed.length > MAX_PROCESSED) state.processed = state.processed.slice(-MAX_PROCESSED);
  const snapshot = `${JSON.stringify(state, null, 2)}\n`;
  writing = writing.then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, snapshot, { mode: 0o600 });
    await fs.rename(tmp, file);
  });
  return writing;
}

/** Итоговые настройки: значения из .env важнее сохранённых в мастере. */
export function settings(state = cached) {
  const o = config.envOverrides;
  return {
    chatId: o.chatId || state.chatId,
    apiKey: o.apiKey || state.steam.apiKey,
    steamId: o.steamId || state.steam.steamId,
    authCode: o.authCode || state.steam.authCode,
    firstShareCode: o.firstShareCode || state.steam.firstShareCode,
    botUsername: state.steam.botUsername,
    steamRefreshToken: state.steam.refreshToken,
    googleClientId: o.googleClientId || state.google.clientId,
    googleClientSecret: o.googleClientSecret || state.google.clientSecret,
    googleRefreshToken: state.google.refreshToken,
    folderId: state.google.folderId,
  };
}

export function isSetupComplete(state = cached) {
  const s = settings(state);
  return Boolean(
    s.chatId && s.apiKey && s.steamId && s.authCode && s.firstShareCode
      && s.steamRefreshToken && s.googleClientId && s.googleClientSecret && s.googleRefreshToken,
  );
}

/** Только для тестов: забыть загруженное состояние. */
export function resetStateCacheForTests() {
  cached = null;
}
