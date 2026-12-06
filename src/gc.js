// Через бот-аккаунт «запускаем» CS2 на несколько секунд и спрашиваем у Game Coordinator
// данные матчей по share-кодам. В ответе есть ссылка на демку на серверах Valve.
import SteamUser from 'steam-user';
import GlobalOffensive from 'globaloffensive';
import { ShareCode } from 'globaloffensive-sharecode';
import { config } from './config.js';
import { explainSteamError } from './steamErrors.js';
import { log } from './log.js';

const CS2_APP_ID = 730;

export class SteamLoginError extends Error {
  constructor(message, cause) {
    super(message);
    this.cause = cause;
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function matchIdFromShareCode(shareCode) {
  const decoded = new ShareCode(String(shareCode)).decode();
  if (!decoded) throw new Error(`Неверный share-код: ${shareCode}`);
  return String(decoded.matchId);
}

function requestOneMatch(csgo, shareCode, timeoutMs) {
  const matchId = matchIdFromShareCode(shareCode);
  return new Promise((resolve, reject) => {
    const onList = (matches) => {
      const found = (matches || []).find((m) => String(m.matchid) === matchId);
      if (!found) return;
      clearTimeout(timer);
      csgo.removeListener('matchList', onList);
      resolve(found);
    };
    const timer = setTimeout(() => {
      csgo.removeListener('matchList', onList);
      reject(new Error(`Game Coordinator не ответил по матчу ${shareCode}.`));
    }, timeoutMs);
    csgo.on('matchList', onList);
    csgo.requestGame(shareCode);
  });
}

/**
 * Возвращает Map(shareCode → данные матча). Матчи, по которым GC не ответил, в Map не попадают.
 * onNewRefreshToken вызывается, когда Steam выдаёт новый токен входа — его нужно сохранить.
 */
export async function fetchMatches(shareCodes, { refreshToken, onNewRefreshToken }) {
  const client = new SteamUser({
    dataDirectory: config.steamDataDir,
    renewRefreshTokens: true,
    autoRelogin: false,
  });
  const csgo = new GlobalOffensive(client);
  const results = new Map();
  let tokenSave = Promise.resolve();

  client.on('refreshToken', (token) => {
    tokenSave = tokenSave.then(() => onNewRefreshToken(token)).catch((err) => {
      log.error('Не удалось сохранить новый токен Steam:', err.message);
    });
  });
  // Без обработчика ошибка после входа уронила бы весь процесс.
  client.on('error', (err) => log.warn('Steam:', explainSteamError(err)));
  csgo.on('error', (err) => log.warn('Game Coordinator:', err.message));

  try {
    await withTimeout(
      new Promise((resolve, reject) => {
        client.once('loggedOn', resolve);
        client.once('error', reject);
        client.logOn({ refreshToken });
      }),
      45_000,
      'Steam не ответил на вход за 45 секунд.',
    ).catch((err) => {
      throw new SteamLoginError(err.eresult ? explainSteamError(err) : err.message, err);
    });
    log.info('Бот-аккаунт вошёл в Steam, запускаю CS2 для Game Coordinator…');

    const gcReady = withTimeout(
      new Promise((resolve) => csgo.once('connectedToGC', resolve)),
      90_000,
      'Не удалось подключиться к Game Coordinator CS2 за 90 секунд. Проверьте, что у бот-аккаунта есть CS2 в библиотеке.',
    );
    client.gamesPlayed([CS2_APP_ID]);
    await gcReady;

    for (const shareCode of shareCodes) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const match = await requestOneMatch(csgo, shareCode, 30_000);
        results.set(shareCode, match);
      } catch (err) {
        log.warn(err.message);
      }
    }
    return results;
  } finally {
    try {
      client.gamesPlayed([]);
    } catch {
      /* ignore */
    }
    // Дадим Steam пару секунд, чтобы зафиксировать выход из игры и выдать токен, если он обновился.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      client.logOff();
    } catch {
      /* ignore */
    }
    await tokenSave;
  }
}
