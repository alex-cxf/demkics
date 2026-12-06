// Достаём из ответа Game Coordinator всё полезное: ссылку на демку, дату, режим, счёт, вашу статистику.

const STEAM_ID64_BASE = 76561197960265728n;

export function accountIdFromSteamId64(steamId64) {
  return Number(BigInt(steamId64) - STEAM_ID64_BASE);
}

function modeName(playerCount, switchedTeams) {
  if (playerCount && playerCount <= 4) return 'Напарники';
  if (switchedTeams) return 'Премьер';
  return 'Соревновательный';
}

export function summarizeMatch(match, mySteamId64) {
  const rounds = Array.isArray(match?.roundstatsall) ? match.roundstatsall : [];
  const first = rounds[0] || {};
  const last = rounds.at(-1) || {};

  const accountIds = (first.reservation?.account_ids || last.reservation?.account_ids || []).map(Number);
  const playerCount = accountIds.filter((id) => id !== 0).length;
  const myIndex = mySteamId64 ? accountIds.indexOf(accountIdFromSteamId64(mySteamId64)) : -1;

  const scores = Array.isArray(last.team_scores) ? last.team_scores : [];
  const score = scores.length >= 2 ? [Number(scores[0]), Number(scores[1])] : null;

  const pick = (arr) => (myIndex >= 0 && Array.isArray(arr) && arr[myIndex] != null ? Number(arr[myIndex]) : null);
  const stats = myIndex >= 0
    ? { kills: pick(last.kills), assists: pick(last.assists), deaths: pick(last.deaths), mvps: pick(last.mvps) }
    : null;

  const matchTime = Number(match?.matchtime) || 0;

  return {
    matchId: String(match?.matchid ?? ''),
    playedAt: matchTime ? new Date(matchTime * 1000) : null,
    demoUrl: typeof last.map === 'string' && /^https?:\/\//.test(last.map) ? last.map : null,
    mode: modeName(playerCount, first.b_switched_teams),
    mapFromGc: match?.watchablematchinfo?.game_map || null,
    score,
    stats,
    durationSec: Number(last.match_duration) || null,
  };
}

/** Короткое ASCII-имя режима для имени файла. */
export function modeSlug(mode) {
  return { Премьер: 'premier', Соревновательный: 'competitive', Напарники: 'wingman' }[mode] || 'match';
}
