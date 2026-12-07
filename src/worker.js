// Одна проверка: новые share-коды → данные матчей у GC → скачать демку → прислать файл в Telegram.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { readState, writeState, settings, isSetupComplete } from './state.js';
import { getAllNewShareCodes } from './steamApi.js';
import { fetchMatches, matchIdFromShareCode } from './gc.js';
import { summarizeMatch } from './matchInfo.js';
import { downloadDemo, readMapName, buildDemoFileName, formatLocalDateTime, DemoNotFoundError } from './demo.js';
import { sendMessage, sendDocument, escapeHtml } from './telegram.js';
import { describeDays } from './schedule.js';
import { log } from './log.js';

const DAY = 24 * 60 * 60 * 1000;
const REPEAT_ERROR_AFTER = 6 * 60 * 60 * 1000; // одну и ту же ошибку напоминаем не чаще раза в 6 часов
const DEMO_KEPT_DAYS = 28; // Valve хранит ссылку на демку около месяца

let running = false;

async function notify(html) {
  const { chatId } = settings(await readState());
  return sendMessage(html, chatId);
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} ГБ`;
  const mb = bytes / 1024 ** 2;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} МБ`;
}

export function formatMatchMessage({ info, mapName, link, size }) {
  const lines = [`🎮 <b>Новый матч: ${escapeHtml(mapName || 'карта неизвестна')}</b>`];
  lines.push(`🏷 ${escapeHtml(info.mode)}`);
  if (info.playedAt) lines.push(`🗓 ${formatLocalDateTime(info.playedAt, config.timeZone)}`);
  if (info.score) lines.push(`📊 Счёт: ${info.score[0]} : ${info.score[1]}`);
  if (info.stats && info.stats.kills != null) {
    const { kills, assists, deaths, mvps } = info.stats;
    lines.push(`🔫 Вы: ${kills} убийств / ${assists ?? 0} помощи / ${deaths ?? 0} смертей${mvps ? `, MVP ×${mvps}` : ''}`);
  }
  if (info.durationSec) lines.push(`⏱ ≈ ${Math.round(info.durationSec / 60)} мин`);
  if (size) lines.push(`💾 Демка: ${formatSize(size)}`);
  if (link) {
    lines.push(`\n⬇️ <a href="${escapeHtml(link)}">Скачать демку</a> — архив .bz2 с сервера Valve, ссылка работает около месяца.`);
  }
  return lines.join('\n');
}

async function reportError(state, text) {
  const now = Date.now();
  const last = state.lastError;
  state.lastError = { text, at: now };
  await writeState(state);
  if (last && last.text === text && now - last.at < REPEAT_ERROR_AFTER) {
    log.warn('(повтор, в Telegram не отправляю)', text);
    state.lastError = last; // сохраняем время первого сообщения
    await writeState(state);
    return;
  }
  log.error(text);
  await notify(`⚠️ ${escapeHtml(text)}`).catch((err) => log.error('Telegram:', err.message));
}

async function clearError(state) {
  if (state.lastError) {
    state.lastError = null;
    await writeState(state);
  }
}

/** Обрабатывает один матч. Возвращает 'done' | 'retry' (попробовать в следующий раз). */
async function processMatch(state, shareCode, match, { force = false } = {}) {
  const info = summarizeMatch(match, settings(await readState()).steamId);
  const ageMs = info.playedAt ? Date.now() - info.playedAt.getTime() : 0;

  if (!force && state.processed.includes(info.matchId)) return 'done';

  if (!info.demoUrl) {
    if (ageMs < DAY) {
      log.info(`Матч ${info.matchId}: ссылки на демку пока нет, попробую позже.`);
      return 'retry';
    }
    await notify(`ℹ️ Для матча от ${info.playedAt ? formatLocalDateTime(info.playedAt, config.timeZone) : '?'} Valve не дала ссылку на демку — пропускаю.`);
    state.processed.push(info.matchId);
    return 'done';
  }

  const localPath = path.join(config.tmpDir, `${info.matchId}.dem`);
  let namedPath = null;
  try {
    log.info(`Скачиваю демку матча ${info.matchId}…`);
    let size;
    try {
      size = await downloadDemo(info.demoUrl, localPath);
    } catch (err) {
      if (err instanceof DemoNotFoundError) {
        if (ageMs < DEMO_KEPT_DAYS * DAY) {
          log.info(`Матч ${info.matchId}: демка ещё не готова на сервере Valve, попробую позже.`);
          return 'retry';
        }
        await notify(`ℹ️ Демка матча от ${formatLocalDateTime(info.playedAt, config.timeZone)} уже удалена с серверов Valve — пропускаю.`);
        state.processed.push(info.matchId);
        return 'done';
      }
      throw err;
    }

    const mapName = info.mapFromGc || (await readMapName(localPath).catch(() => null));
    const fileName = buildDemoFileName(info, mapName, config.timeZone);
    const { chatId } = settings(state);

    if (config.useLocalApi) {
      // Файл с понятным именем — так он и придёт в Telegram.
      namedPath = path.join(config.tmpDir, fileName);
      await fsp.rename(localPath, namedPath);
      log.info(`Отправляю в Telegram: ${fileName} (${formatSize(size)})…`);
      await sendDocument(namedPath, formatMatchMessage({ info, mapName, size }), chatId);
    } else {
      // Без своего сервера Bot API файл больше 50 МБ не отправить — даём ссылку Valve.
      await sendMessage(formatMatchMessage({ info, mapName, size, link: info.demoUrl }), chatId);
    }

    if (!state.processed.includes(info.matchId)) state.processed.push(info.matchId);
    state.lastUploadAt = Date.now();
    await writeState(state);
    log.info(`Готово: ${fileName}`);
    return 'done';
  } finally {
    await fsp.rm(localPath, { force: true });
    await fsp.rm(`${localPath}.part`, { force: true });
    if (namedPath) await fsp.rm(namedPath, { force: true });
  }
}

/** Возвращает короткий текст результата (для команды /check). */
export async function runCheck({ manual = false } = {}) {
  if (running) return '⏳ Проверка уже идёт, подождите.';
  running = true;
  const state = await readState();
  try {
    state.lastCheckAt = Date.now();
    await writeState(state);

    if (!isSetupComplete(state)) return '⚙️ Настройка ещё не завершена — напишите боту /start.';
    const s = settings(state);

    const firstRun = !state.lastShareCode;
    const knownCode = state.lastShareCode || s.firstShareCode;
    const newCodes = await getAllNewShareCodes({
      apiKey: s.apiKey,
      steamId: s.steamId,
      authCode: s.authCode,
      knownCode,
    });
    // При первом запуске обрабатываем и матч, с которого начали.
    const queue = (firstRun ? [s.firstShareCode, ...newCodes] : newCodes).filter(
      (code) => !state.processed.includes(matchIdFromShareCode(code)),
    );
    if (firstRun && !queue.length) {
      state.lastShareCode = newCodes.at(-1) || s.firstShareCode;
      await writeState(state);
    }
    if (!queue.length) {
      await clearError(state);
      log.info('Новых матчей нет.');
      return '✅ Новых матчей нет.';
    }

    log.info(`Новых матчей: ${queue.length}. Запрашиваю ссылки на демки…`);
    const matches = await fetchMatches(queue, {
      refreshToken: s.steamRefreshToken,
      onNewRefreshToken: async (token) => {
        state.steam.refreshToken = token;
        await writeState(state);
      },
    });

    let done = 0;
    for (const code of queue) {
      const match = matches.get(code);
      if (!match) {
        await reportError(state, 'Game Coordinator не вернул данные матча. Попробую при следующей проверке.');
        break;
      }
      // eslint-disable-next-line no-await-in-loop
      const result = await processMatch(state, code, match);
      if (result === 'retry') break;
      state.lastShareCode = code;
      // eslint-disable-next-line no-await-in-loop
      await writeState(state);
      done += 1;
    }
    if (done === queue.length) await clearError(state);
    const left = queue.length - done;
    return left ? `⏳ Загружено матчей: ${done}. Ещё ${left} — при следующей проверке.` : `✅ Загружено матчей: ${done}.`;
  } catch (err) {
    const text = err?.message || String(err);
    await reportError(state, text);
    return `❌ ${escapeHtml(text)}`;
  } finally {
    running = false;
    if (manual) log.info('Ручная проверка завершена.');
  }
}

/** Ещё раз прислать демку последнего обработанного матча (команда /last). */
export async function resendLast() {
  if (running) return '⏳ Проверка уже идёт, подождите.';
  const state = await readState();
  if (!isSetupComplete(state)) return '⚙️ Настройка ещё не завершена — напишите боту /start.';
  const code = state.lastShareCode || settings(state).firstShareCode;
  running = true;
  try {
    const matches = await fetchMatches([code], {
      refreshToken: settings(state).steamRefreshToken,
      onNewRefreshToken: async (token) => {
        state.steam.refreshToken = token;
        await writeState(state);
      },
    });
    const match = matches.get(code);
    if (!match) return '❌ Game Coordinator не вернул данные матча. Попробуйте позже.';
    const result = await processMatch(state, code, match, { force: true });
    return result === 'done' ? '✅ Готово.' : '⏳ Демка пока недоступна на сервере Valve, попробуйте позже.';
  } catch (err) {
    return `❌ ${escapeHtml(err?.message || String(err))}`;
  } finally {
    running = false;
  }
}

export async function statusText() {
  const state = await readState();
  const fmt = (ms) => (ms ? formatLocalDateTime(new Date(ms), config.timeZone) : 'ещё не было');
  const s = settings(state);
  const lines = [
    '📋 <b>Состояние бота</b>',
    `Настройка: ${isSetupComplete(state) ? 'завершена' : 'не завершена (/start)'}`,
    `Последняя проверка: ${fmt(state.lastCheckAt)}`,
    `Последняя загрузка: ${fmt(state.lastUploadAt)}`,
    `Загружено демок: ${state.processed.length}`,
    `Бот-аккаунт Steam: ${s.steamRefreshToken ? `вошёл${s.botUsername ? ` (${escapeHtml(s.botUsername)})` : ''}` : 'не вошёл'}`,
    `Демки: ${config.useLocalApi ? 'файлом в Telegram (свой сервер Bot API)' : 'ссылкой Valve (файлы больше 50 МБ без своего сервера Bot API не отправить)'}`,
    `Проверяю: ${describeDays(config.checkDaysRaw)}, каждые ${config.checkEveryMinutes} мин`,
  ];
  if (state.lastError) lines.push(`Последняя ошибка: ${escapeHtml(state.lastError.text)}`);
  return lines.join('\n');
}
