// Steam Web API: по share-коду одного матча узнаём share-код следующего.
// Документация Valve: developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Access_Match_History

const API_URL = 'https://api.steampowered.com/ICSGOPlayers_730/GetNextMatchSharingCode/v1';
const MAX_CODES_PER_CHECK = 50;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SteamApiError extends Error {}

function explainStatus(status) {
  switch (status) {
    case 403:
      return 'Steam отказал в доступе (403): проверьте STEAM_API_KEY, MY_STEAM_ID64 и MY_AUTH_CODE. Если вы сбрасывали код аутентификации, вставьте новый.';
    case 412:
      return 'Steam не принял share-код (412): он не от этого аккаунта или слишком старый. Возьмите свежий share-код последнего матча.';
    case 429:
      return 'Слишком много запросов к Steam (429). Бот попробует позже.';
    case 500:
    case 502:
    case 503:
    case 504:
      return `Серверы Steam временно недоступны (${status}). Бот попробует позже.`;
    default:
      return `Steam Web API вернул ошибку ${status}.`;
  }
}

/** Следующий share-код после knownCode или null, если нового матча пока нет. */
export async function getNextShareCode({ apiKey, steamId, authCode, knownCode, fetchImpl = fetch }) {
  const url = new URL(API_URL);
  url.searchParams.set('key', apiKey);
  url.searchParams.set('steamid', steamId);
  url.searchParams.set('steamidkey', authCode);
  url.searchParams.set('knowncode', knownCode);

  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new SteamApiError(`Не удалось связаться со Steam Web API: ${err.message}`);
  }

  if (res.status === 202) return null; // новых матчей нет
  if (!res.ok) throw new SteamApiError(explainStatus(res.status));

  let body;
  try {
    body = await res.json();
  } catch {
    throw new SteamApiError('Steam Web API вернул непонятный ответ.');
  }
  const next = body?.result?.nextcode;
  if (!next || next === 'n/a') return null;
  return String(next);
}

/** Все новые share-коды после knownCode (по порядку, от старых к новым). */
export async function getAllNewShareCodes({ apiKey, steamId, authCode, knownCode, fetchImpl = fetch, delayMs = 1100 }) {
  const codes = [];
  let current = knownCode;
  for (let i = 0; i < MAX_CODES_PER_CHECK; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const next = await getNextShareCode({ apiKey, steamId, authCode, knownCode: current, fetchImpl });
    if (!next || next === current || codes.includes(next)) break;
    codes.push(next);
    current = next;
    // eslint-disable-next-line no-await-in-loop
    if (delayMs) await sleep(delayMs);
  }
  return codes;
}
