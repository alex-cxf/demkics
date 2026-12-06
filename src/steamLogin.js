// Вход бот-аккаунта по логину и паролю. Код Steam Guard спрашиваем через askCode (в Telegram).
// Пароль нигде не сохраняется — остаётся только токен входа.
import SteamUser from 'steam-user';
import { config } from './config.js';
import { explainSteamError } from './steamErrors.js';

export class SteamLoginFailed extends Error {
  constructor(message, { badPassword = false } = {}) {
    super(message);
    this.badPassword = badPassword;
  }
}

/**
 * askCode(domain, lastCodeWrong) → Promise<string>: domain — почта (…@gmail.com) или null для приложения.
 * Возвращает { refreshToken, csLicenseAdded }.
 */
export function loginWithPassword({ username, password, askCode, timeoutMs = 15 * 60_000 }) {
  return new Promise((resolve, reject) => {
    const client = new SteamUser({ dataDirectory: config.steamDataDir, autoRelogin: false });
    let refreshToken = null;
    let finished = false;

    const finish = (err, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        client.logOff();
      } catch {
        /* ignore */
      }
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => finish(new SteamLoginFailed('Steam не дождался кода — вход отменён. Попробуйте ещё раз.')), timeoutMs);

    client.on('refreshToken', (token) => {
      refreshToken = token;
    });

    client.on('steamGuard', (domain, callback, lastCodeWrong) => {
      Promise.resolve(askCode(domain, lastCodeWrong))
        .then((code) => callback(String(code).trim().toUpperCase()))
        .catch((err) => finish(err instanceof SteamLoginFailed ? err : new SteamLoginFailed(err.message)));
    });

    client.on('error', (err) => {
      finish(new SteamLoginFailed(explainSteamError(err), { badPassword: err?.eresult === SteamUser.EResult.InvalidPassword }));
    });

    client.on('loggedOn', async () => {
      let csLicenseAdded = false;
      try {
        const result = await client.requestFreeLicense([730]);
        csLicenseAdded = (result?.grantedAppIds || []).includes(730);
      } catch {
        /* CS2 уже есть или Steam не ответил — не страшно */
      }
      // Токен приходит вместе со входом, иногда чуть позже.
      for (let i = 0; i < 30 && !refreshToken; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!refreshToken) finish(new SteamLoginFailed('Steam не выдал токен входа. Попробуйте ещё раз через пару минут.'));
      else finish(null, { refreshToken, csLicenseAdded });
    });

    client.logOn({ accountName: username, password });
  });
}
