// Steam Web API: по share-коду одного матча узнаём share-код следующего.
// Документация Valve: developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Access_Match_History

const API_URL = 'https://api.steampowered.com/ICSGOPlayers_730/GetNextMatchSharingCode/v1';
const MAX_CODES_PER_CHECK = 50;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SteamApiError extends Error {}

function explainStatus(status) {
  switch (status) {
    case 403:
      return 'Steam отказал в доступе к истории матчей (403): ключ Web API или код истории матчей не подходят. Если вы сбрасывали код — пришлите новый: /authcode';
    case 412:
      return 'Steam не принял код матча (412): он не с вашего аккаунта или слишком старый. Пришлите код свежего матча: /sharecode';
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

async function steamGetJson(url, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new SteamApiError(`Не удалось связаться со Steam: ${err.message}`);
  }
  if (res.status === 401 || res.status === 403) throw new SteamApiError('Steam не принял ключ Web API. Проверьте, что скопировали его целиком.');
  if (!res.ok) throw new SteamApiError(explainStatus(res.status));
  try {
    return await res.json();
  } catch {
    throw new SteamApiError('Steam вернул непонятный ответ.');
  }
}

/** Ссылка вида steamcommunity.com/id/имя → SteamID64. */
export async function resolveVanity({ apiKey, vanity, fetchImpl = fetch }) {
  const url = new URL('https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/');
  url.searchParams.set('key', apiKey);
  url.searchParams.set('vanityurl', vanity);
  const body = await steamGetJson(url, fetchImpl);
  if (body?.response?.success !== 1 || !body.response.steamid) return null;
  return String(body.response.steamid);
}

/** Имя профиля — заодно проверяет, что ключ API рабочий. */
export async function getPersonaName({ apiKey, steamId, fetchImpl = fetch }) {
  const url = new URL('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/');
  url.searchParams.set('key', apiKey);
  url.searchParams.set('steamids', steamId);
  const body = await steamGetJson(url, fetchImpl);
  return body?.response?.players?.[0]?.personaname ?? null;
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
