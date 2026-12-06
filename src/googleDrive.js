// Google Диск без сторонних программ: вход по коду на google.com/device и загрузка файлов частями.
// Доступ drive.file — бот видит только файлы и папки, которые создал сам.
import fsp from 'node:fs/promises';
import { config } from './config.js';
import { readState, writeState, settings } from './state.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEVICE_URL = 'https://oauth2.googleapis.com/device/code';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const CHUNK = 32 * 1024 * 1024; // кратно 256 КБ, как требует Google
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class GoogleAuthError extends Error {}

function form(params) {
  return new URLSearchParams(params).toString();
}

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form(params),
    signal: AbortSignal.timeout(30_000),
  });
  let body = {};
  try {
    body = await res.json();
  } catch {
    /* пустой ответ */
  }
  return { status: res.status, body };
}

// ── Вход по коду устройства ──

/** Шаг 1: получить код, который пользователь введёт на google.com/device. */
export async function startDeviceLogin(clientId) {
  const { status, body } = await postForm(DEVICE_URL, { client_id: clientId, scope: SCOPE });
  if (status !== 200) {
    if (body.error === 'invalid_client' || body.error === 'unauthorized_client') {
      throw new GoogleAuthError('Google не принял Client ID. Нужен клиент типа «TVs and Limited Input devices».');
    }
    throw new GoogleAuthError(`Google: ${body.error_description || body.error || status}`);
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    url: body.verification_url || body.verification_uri || 'https://www.google.com/device',
    intervalSec: Number(body.interval) || 5,
    expiresAt: Date.now() + (Number(body.expires_in) || 1800) * 1000,
  };
}

/** Шаг 2: ждать, пока пользователь подтвердит доступ. Возвращает refresh token. */
export async function waitForDeviceLogin({ clientId, clientSecret, deviceCode, intervalSec, expiresAt }, { signal } = {}) {
  let interval = intervalSec;
  while (Date.now() < expiresAt) {
    if (signal?.aborted) throw new GoogleAuthError('Подключение Google Диска отменено.');
    // eslint-disable-next-line no-await-in-loop
    await sleep(interval * 1000);
    // eslint-disable-next-line no-await-in-loop
    const { status, body } = await postForm(TOKEN_URL, {
      client_id: clientId,
      client_secret: clientSecret,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    if (status === 200 && body.refresh_token) return body.refresh_token;
    if (body.error === 'authorization_pending') continue;
    if (body.error === 'slow_down') {
      interval += 5;
      continue;
    }
    if (body.error === 'access_denied') throw new GoogleAuthError('Доступ к Google Диску не разрешён (нажали «Отмена»).');
    if (body.error === 'invalid_client') throw new GoogleAuthError('Google не принял Client secret. Проверьте его.');
    if (body.error === 'expired_token') break;
    throw new GoogleAuthError(`Google: ${body.error_description || body.error || status}`);
  }
  throw new GoogleAuthError('Время на ввод кода истекло.');
}

// ── Токен доступа ──

let accessCache = { token: null, expiresAt: 0, refreshToken: null };

async function accessToken() {
  const s = settings(await readState());
  if (!s.googleRefreshToken) throw new GoogleAuthError('Google Диск ещё не подключён. Напишите боту /setup.');
  if (accessCache.token && accessCache.refreshToken === s.googleRefreshToken && Date.now() < accessCache.expiresAt - 60_000) {
    return accessCache.token;
  }
  const { status, body } = await postForm(TOKEN_URL, {
    client_id: s.googleClientId,
    client_secret: s.googleClientSecret,
    refresh_token: s.googleRefreshToken,
    grant_type: 'refresh_token',
  });
  if (status !== 200 || !body.access_token) {
    if (body.error === 'invalid_grant') {
      throw new GoogleAuthError('Доступ к Google Диску истёк или отозван. Подключите заново: /google');
    }
    throw new GoogleAuthError(`Google не выдал доступ: ${body.error_description || body.error || status}`);
  }
  accessCache = { token: body.access_token, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000, refreshToken: s.googleRefreshToken };
  return accessCache.token;
}

async function driveFetch(url, init = {}, { retries = 3 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const token = await accessToken();
    let res;
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await fetch(url, {
        ...init,
        headers: { ...(init.headers || {}), authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(init.timeoutMs || 60_000),
      });
    } catch (err) {
      if (attempt >= retries) throw new Error(`Google Диск недоступен: ${err.message}`);
      // eslint-disable-next-line no-await-in-loop
      await sleep(2000 * attempt);
      continue;
    }
    if (res.status === 401 && attempt < retries) {
      accessCache.token = null;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(3000 * attempt);
      continue;
    }
    return res;
  }
}

async function driveJson(url, init) {
  const res = await driveFetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body?.error?.message || res.status;
    if (res.status === 403 && /storage quota|storageQuotaExceeded/i.test(String(reason))) {
      throw new Error('На Google Диске закончилось место.');
    }
    throw new Error(`Google Диск: ${reason}`);
  }
  return body;
}

// ── Папка ──

export async function ensureFolder() {
  const state = await readState();
  const s = settings(state);
  if (s.folderId) {
    const res = await driveFetch(`${API}/files/${encodeURIComponent(s.folderId)}?fields=id,trashed`);
    if (res.ok) {
      const info = await res.json();
      if (!info.trashed) return s.folderId;
    }
  }
  const name = config.driveFolder.replace(/'/g, "\\'");
  const q = encodeURIComponent(`name='${name}' and mimeType='${FOLDER_MIME}' and trashed=false`);
  const found = await driveJson(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
  let folderId = found.files?.[0]?.id;
  if (!folderId) {
    const created = await driveJson(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: config.driveFolder, mimeType: FOLDER_MIME }),
    });
    folderId = created.id;
  }
  state.google.folderId = folderId;
  await writeState(state);
  return folderId;
}

// ── Загрузка ──

async function readChunk(handle, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** Сколько байт Google уже принял (по заголовку Range у ответа 308). */
function receivedFromRange(res) {
  const range = res.headers.get('range');
  const m = range && range.match(/bytes=0-(\d+)/);
  return m ? Number(m[1]) + 1 : 0;
}

/** Загружает файл в папку бота. Возвращает { id, link }. */
export async function uploadFile(localPath, fileName) {
  const folderId = await ensureFolder();
  const { size } = await fsp.stat(localPath);

  const start = await driveFetch(`${UPLOAD_API}/files?uploadType=resumable&fields=id,webViewLink`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-type': 'application/octet-stream',
      'x-upload-content-length': String(size),
    },
    body: JSON.stringify({ name: fileName, parents: [folderId] }),
  });
  if (!start.ok) {
    const body = await start.json().catch(() => ({}));
    throw new Error(`Google Диск не начал загрузку: ${body?.error?.message || start.status}`);
  }
  const sessionUrl = start.headers.get('location');
  if (!sessionUrl) throw new Error('Google Диск не вернул адрес для загрузки.');

  const handle = await fsp.open(localPath, 'r');
  try {
    let offset = 0;
    let failures = 0;
    for (;;) {
      const length = Math.min(CHUNK, size - offset);
      // eslint-disable-next-line no-await-in-loop
      const chunk = length > 0 ? await readChunk(handle, offset, length) : Buffer.alloc(0);
      const end = offset + chunk.length - 1;
      let res;
      try {
        // eslint-disable-next-line no-await-in-loop
        res = await fetch(sessionUrl, {
          method: 'PUT',
          headers: { 'content-range': size === 0 ? 'bytes */0' : `bytes ${offset}-${end}/${size}` },
          body: chunk,
          signal: AbortSignal.timeout(10 * 60_000),
        });
      } catch (err) {
        res = null;
        if (++failures > 5) throw new Error(`Загрузка на Google Диск прервалась: ${err.message}`);
      }

      if (res && (res.status === 200 || res.status === 201)) {
        const body = await res.json();
        return { id: body.id, link: body.webViewLink || `https://drive.google.com/file/d/${body.id}/view` };
      }
      if (res && res.status === 308) {
        offset = receivedFromRange(res);
        failures = 0;
        continue;
      }
      if (res && res.status === 404) throw new Error('Сессия загрузки на Google Диск истекла. Попробую позже.');
      if (res && res.status < 500 && res.status !== 429) {
        const body = await res.json().catch(() => ({}));
        throw new Error(`Google Диск отклонил загрузку: ${body?.error?.message || res.status}`);
      }
      if (res && ++failures > 5) throw new Error(`Google Диск ответил ${res.status} при загрузке.`);
      // Ошибка сети или сервера: спросим, сколько уже дошло, и продолжим с этого места.
      // eslint-disable-next-line no-await-in-loop
      await sleep(3000 * failures);
      try {
        // eslint-disable-next-line no-await-in-loop
        const status = await fetch(sessionUrl, { method: 'PUT', headers: { 'content-range': `bytes */${size}` }, signal: AbortSignal.timeout(60_000) });
        if (status.status === 200 || status.status === 201) {
          const body = await status.json();
          return { id: body.id, link: body.webViewLink || `https://drive.google.com/file/d/${body.id}/view` };
        }
        if (status.status === 308) offset = receivedFromRange(status);
      } catch {
        /* попробуем ещё раз в следующем круге */
      }
    }
  } finally {
    await handle.close();
  }
}

/** Ссылка для всех, у кого она есть (DRIVE_LINK_MODE=public). */
export async function makePublic(fileId) {
  await driveJson(`${API}/files/${encodeURIComponent(fileId)}/permissions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
}

/** Свободное место на Диске в байтах или null. */
export async function freeSpace() {
  try {
    const about = await driveJson(`${API}/about?fields=storageQuota`);
    const q = about.storageQuota || {};
    if (!q.limit) return null;
    return Number(q.limit) - Number(q.usage || 0);
  } catch {
    return null;
  }
}

/** Только для тестов. */
export function resetGoogleCacheForTests() {
  accessCache = { token: null, expiresAt: 0, refreshToken: null };
}

