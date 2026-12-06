import SteamUser from 'steam-user';

const E = SteamUser.EResult;

export const RELOGIN_HINT = 'Войдите заново: docker compose run --rm bot node src/login.js';

/** Понятное объяснение ошибки входа в Steam. */
export function explainSteamError(err) {
  const code = err?.eresult;
  switch (code) {
    case E.InvalidPassword:
      return 'Неверный логин или пароль бот-аккаунта Steam (STEAM_BOT_USERNAME / STEAM_BOT_PASSWORD).';
    case E.AccessDenied:
    case E.Expired:
    case E.Revoked:
    case E.InvalidSignature:
      return `Сохранённый вход бот-аккаунта больше не действует. ${RELOGIN_HINT}`;
    case E.RateLimitExceeded:
    case E.AccountLoginDeniedThrottle:
      return 'Steam временно заблокировал попытки входа из-за слишком частых попыток. Подождите 30–60 минут.';
    case E.TwoFactorCodeMismatch:
    case E.InvalidLoginAuthCode:
    case E.AccountLogonDenied:
      return 'Неверный код Steam Guard. Попробуйте ещё раз со свежим кодом.';
    case E.LoggedInElsewhere:
      return 'Бот-аккаунт сейчас запущен где-то ещё (например, в клиенте Steam). Закройте ту сессию.';
    case E.ServiceUnavailable:
    case E.TryAnotherCM:
    case E.NoConnection:
      return 'Серверы Steam сейчас недоступны. Бот попробует позже.';
    default:
      return `Ошибка Steam: ${err?.message || err}${code ? ` (код ${code})` : ''}`;
  }
}

export function needsRelogin(err) {
  return [E.AccessDenied, E.Expired, E.Revoked, E.InvalidSignature].includes(err?.eresult);
}
