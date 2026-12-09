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
const GIVE_UP_AFTER = 2 * DAY; // если Valve так и не отдала демку за 2 дня с момента, как бот увидел матч
const MAX_PER_CHECK = 15; // сколько матчей обрабатывать за одну проверку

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
/**
 * Обрабатывает один матч.
 * → { status: 'done', sent } — готово (или пропущено с сообщением);
 *   { status: 'retry', reason, demoUrl, playedAt } — Valve пока не отдаёт демку, попробуем позже.
 */
async function processMatch(state, shareCode, match, { force = false } = {}) {
  const info = summarizeMatch(match, settings(state).steamId);
  const matchAgeMs = info.playedAt ? Date.now() - info.playedAt.getTime() : 0;
  const when = info.playedAt ? formatLocalDateTime(info.playedAt, config.timeZone) : '?';
  const wait = (reason) => ({ status: 'retry', reason, demoUrl: info.demoUrl, playedAt: info.playedAt?.getTime() ?? null, matchId: info.matchId });

  if (!force && state.processed.includes(info.matchId)) return { status: 'done', sent: false };

  if (!info.demoUrl) {
    log.info(`Матч ${info.matchId} (${when}): Valve пока не дала ссылку на демку.`);
    return wait('Valve пока не дала ссылку на демку');
  }

  const localPath = path.join(config.tmpDir, `${info.matchId}.dem`);
  let namedPath = null;
  try {
    log.info(`Скачиваю демку матча ${info.matchId} (${when})…`);
    let size;
    try {
      size = await downloadDemo(info.demoUrl, localPath);
    } catch (err) {
      if (!(err instanceof DemoNotFoundError)) throw err;
      if (matchAgeMs > DEMO_KEPT_DAYS * DAY) {
        await notify(`ℹ️ Демка матча от ${when} уже удалена с серверов Valve — пропускаю.`);
        markProcessed(state, info.matchId);
        return { status: 'done', sent: false };
      }
      log.info(`Матч ${info.matchId} (${when}): демки пока нет на сервере Valve (404).`);
      return wait('демки пока нет на сервере Valve');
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

    markProcessed(state, info.matchId);
    state.lastUploadAt = Date.now();
    state.lastSentCode = shareCode;
    await writeState(state);
    log.info(`Готово: ${fileName}`);
    return { status: 'done', sent: true };
  } finally {
    await fsp.rm(localPath, { force: true });
    await fsp.rm(`${localPath}.part`, { force: true });
    if (namedPath) await fsp.rm(namedPath, { force: true });
  }
}

function markProcessed(state, matchId) {
  if (!state.processed.includes(matchId)) state.processed.push(matchId);
}

function addPending(state, code) {
  if (state.processed.includes(matchIdFromShareCode(code))) return;
  if (state.pending.some((p) => p.code === code)) return;
  state.pending.push({ code, firstSeenAt: Date.now() });
}

function describeWaiting(items) {
  const lines = items.slice(0, 5).map((p) => {
    const when = p.playedAt ? formatLocalDateTime(new Date(p.playedAt), config.timeZone) : 'дата неизвестна';
    return `• ${when} — ${escapeHtml(p.reason || 'ещё не проверял')}`;
  });
  if (items.length > 5) lines.push(`• …и ещё ${items.length - 5}`);
  return lines.join('\n');
}

/**
 * Одна проверка. Новые матчи встают в очередь (state.pending); каждый обрабатывается сам по себе,
 * так что матч, демку которого Valve ещё не выложила, не задерживает остальные.
 * Возвращает короткий текст результата (для команды /check).
 */
export async function runCheck({ manual = false } = {}) {
  if (running) return '⏳ Проверка уже идёт, подождите.';
  running = true;
  const state = await readState();
  try {
    state.lastCheckAt = Date.now();
    if (!Array.isArray(state.pending)) state.pending = [];
    await writeState(state);

    if (!isSetupComplete(state)) return '⚙️ Настройка ещё не завершена — напишите боту /start.';
    const s = settings(state);

    // 1. Продолжаем цепочку матчей от последнего известного кода.
    if (!state.lastShareCode) {
      addPending(state, s.firstShareCode);
      state.lastShareCode = s.firstShareCode;
    }
    const newCodes = await getAllNewShareCodes({
      apiKey: s.apiKey,
      steamId: s.steamId,
      authCode: s.authCode,
      knownCode: state.lastShareCode,
    });
    for (const code of newCodes) addPending(state, code);
    if (newCodes.length) state.lastShareCode = newCodes.at(-1);
    await writeState(state);

    if (!state.pending.length) {
      await clearError(state);
      log.info('Новых матчей нет.');
      return '✅ Новых матчей нет.';
    }

    // 2. Ссылки на демки у Game Coordinator — за один вход в Steam.
    const batch = state.pending.slice(0, MAX_PER_CHECK);
    log.info(`Матчей в очереди: ${state.pending.length}. Запрашиваю ссылки на демки…`);
    const matches = await fetchMatches(batch.map((p) => p.code), {
      refreshToken: s.steamRefreshToken,
      onNewRefreshToken: async (token) => {
        state.steam.refreshToken = token;
        await writeState(state);
      },
    });
    if (!matches.size) {
      await reportError(state, 'Game Coordinator не вернул данные матчей. Попробую при следующей проверке.');
      return `⏳ Game Coordinator не ответил. В очереди матчей: ${state.pending.length}.`;
    }

    // 3. Каждый матч отдельно: готовые отправляем, остальные ждут.
    let sent = 0;
    let firstFailure = null;
    for (const item of batch) {
      const match = matches.get(item.code);
      let result;
      if (!match) {
        result = { status: 'retry', reason: 'Game Coordinator не вернул данные матча' };
      } else {
        try {
          // eslint-disable-next-line no-await-in-loop
          result = await processMatch(state, item.code, match);
        } catch (err) {
          result = { status: 'retry', reason: err?.message || String(err) };
          firstFailure ??= result.reason;
          log.error(result.reason);
        }
      }

      if (result.status === 'done') {
        state.pending = state.pending.filter((p) => p !== item);
        if (result.sent) sent += 1;
      } else {
        Object.assign(item, {
          reason: result.reason,
          ...(result.demoUrl ? { demoUrl: result.demoUrl } : {}),
          ...(result.playedAt ? { playedAt: result.playedAt } : {}),
          ...(result.matchId ? { matchId: result.matchId } : {}),
        });
        if (Date.now() - item.firstSeenAt > GIVE_UP_AFTER) {
          const when = item.playedAt ? formatLocalDateTime(new Date(item.playedAt), config.timeZone) : 'неизвестной даты';
          const link = item.demoUrl ? `\nПопробовать вручную: <a href="${escapeHtml(item.demoUrl)}">ссылка Valve</a>` : '';
          // eslint-disable-next-line no-await-in-loop
          await notify(`ℹ️ Не получилось забрать демку матча от ${when}: ${escapeHtml(item.reason)}. Пропускаю его.${link}`).catch(() => {});
          if (item.matchId) markProcessed(state, item.matchId);
          state.pending = state.pending.filter((p) => p !== item);
        }
      }
      // eslint-disable-next-line no-await-in-loop
      await writeState(state);
    }

    if (firstFailure) await reportError(state, firstFailure);
    else await clearError(state);

    const parts = [sent ? `✅ Прислано демок: ${sent}.` : '✅ Новых готовых демок нет.'];
    if (state.pending.length) {
      parts.push(`⏳ Ждут: ${state.pending.length}\n${describeWaiting(state.pending)}\nПопробую снова при следующей проверке.`);
    }
    return parts.join('\n\n');
  } catch (err) {
    const text = err?.message || String(err);
    await reportError(state, text);
    return `❌ ${escapeHtml(text)}`;
  } finally {
    running = false;
    if (manual) log.info('Ручная проверка завершена.');
  }
}

/** Ещё раз прислать демку последнего отправленного матча (команда /last). */
export async function resendLast() {
  if (running) return '⏳ Проверка уже идёт, подождите.';
  const state = await readState();
  if (!isSetupComplete(state)) return '⚙️ Настройка ещё не завершена — напишите боту /start.';
  const code = state.lastSentCode || state.lastShareCode || settings(state).firstShareCode;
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
    return result.status === 'done' ? '✅ Готово.' : `⏳ ${escapeHtml(result.reason)}. Попробуйте позже.`;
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
    `Прислано демок: ${state.processed.length}`,
    ...(state.pending?.length ? [`Ждут в очереди: ${state.pending.length}\n${describeWaiting(state.pending)}`] : []),
    `Бот-аккаунт Steam: ${s.steamRefreshToken ? `вошёл${s.botUsername ? ` (${escapeHtml(s.botUsername)})` : ''}` : 'не вошёл'}`,
    `Демки: ${config.useLocalApi ? 'файлом в Telegram (свой сервер Bot API)' : 'ссылкой Valve (файлы больше 50 МБ без своего сервера Bot API не отправить)'}`,
    `Проверяю: ${describeDays(config.checkDaysRaw)}, каждые ${config.checkEveryMinutes} мин`,
  ];
  if (state.lastError) lines.push(`Последняя ошибка: ${escapeHtml(state.lastError.text)}`);
  return lines.join('\n');
}
