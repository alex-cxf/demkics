// Состояние бота хранится в /data/state.json, чтобы переживать перезапуски.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const MAX_PROCESSED = 500;

function emptyState() {
  return {
    lastShareCode: null, // последний обработанный share-код
    refreshToken: null, // токен входа бот-аккаунта Steam
    processed: [], // matchId уже загруженных демок
    lastCheckAt: null,
    lastUploadAt: null,
    lastError: null, // { text, at } — чтобы не присылать одну и ту же ошибку каждые 10 минут
  };
}

export async function readState(file = config.stateFile) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return { ...emptyState(), ...JSON.parse(raw) };
  } catch (err) {
    if (err.code === 'ENOENT') return emptyState();
    throw new Error(`Не удалось прочитать ${file}: ${err.message}`);
  }
}

export async function writeState(state, file = config.stateFile) {
  if (state.processed.length > MAX_PROCESSED) {
    state.processed = state.processed.slice(-MAX_PROCESSED);
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
}
