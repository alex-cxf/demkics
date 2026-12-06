// Скачивание демки с серверов Valve (.dem.bz2) и распаковка в обычный .dem.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import bz2 from 'unbzip2-stream';
import { modeSlug } from './matchInfo.js';

export class DemoNotFoundError extends Error {}

export async function downloadDemo(url, destPath, { fetchImpl = fetch } = {}) {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(20 * 60 * 1000) });
  } catch (err) {
    throw new Error(`Не удалось скачать демку: ${err.message}`);
  }
  if (res.status === 404 || res.status === 410) {
    throw new DemoNotFoundError('Сервер Valve не нашёл демку (ещё не готова или уже удалена).');
  }
  if (!res.ok || !res.body) throw new Error(`Сервер Valve ответил ошибкой ${res.status}.`);

  const partPath = `${destPath}.part`;
  try {
    const source = Readable.fromWeb(res.body);
    const steps = url.endsWith('.bz2') ? [source, bz2(), fs.createWriteStream(partPath)] : [source, fs.createWriteStream(partPath)];
    await pipeline(...steps);
    await fsp.rename(partPath, destPath);
  } catch (err) {
    await fsp.rm(partPath, { force: true });
    throw new Error(`Ошибка при скачивании или распаковке демки: ${err.message}`);
  }
  const { size } = await fsp.stat(destPath);
  return size;
}

/**
 * Ищет название карты (de_mirage, cs_office…) в заголовке демки.
 * Заголовок — protobuf: перед строкой стоит её длина, по ней берём ровно название
 * (иначе следующий байт-тег, например '2', прилип бы к имени: de_mirage2).
 */
export function extractMapName(buffer) {
  const text = buffer.toString('latin1');
  const re = /(?<![A-Za-z0-9_])(?:de|cs|ar|dz|gd)_/g;
  let fallback = null;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index;
    const len = start > 0 ? buffer[start - 1] : 0;
    if (len >= 5 && len <= 64) {
      const candidate = text.slice(start, start + len);
      if (/^[a-z0-9_]+$/.test(candidate)) return candidate;
    }
    if (!fallback) {
      const loose = text.slice(start).match(/^[a-z0-9_]{4,40}/);
      if (loose) fallback = loose[0];
    }
  }
  return fallback;
}

export async function readMapName(demoPath) {
  const handle = await fsp.open(demoPath, 'r');
  try {
    const buffer = Buffer.alloc(16 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return extractMapName(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function localParts(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return parts;
}

/** Имя файла на Диске: 2026-12-05_21-30_de_mirage_13-11_premier.dem (только латиница — удобно для playdemo). */
export function buildDemoFileName(info, mapName, timeZone) {
  const date = info.playedAt || new Date();
  const p = localParts(date, timeZone);
  const map = (mapName || 'unknown_map').replace(/[^a-z0-9_]/gi, '');
  const score = info.score ? `_${info.score[0]}-${info.score[1]}` : '';
  return `${p.year}-${p.month}-${p.day}_${p.hour}-${p.minute}_${map}${score}_${modeSlug(info.mode)}.dem`;
}

export function formatLocalDateTime(date, timeZone) {
  const p = localParts(date, timeZone);
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}
