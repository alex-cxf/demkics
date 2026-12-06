import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Asia/Tashkent';
const { parseDays, isShareCode, isAuthCode, isApiKey, parseSteamProfile, isGoogleClientId } = await import('../src/config.js');
const { extractMapName, buildDemoFileName, formatLocalDateTime } = await import('../src/demo.js');
const { summarizeMatch, accountIdFromSteamId64 } = await import('../src/matchInfo.js');
const { getAllNewShareCodes, getNextShareCode } = await import('../src/steamApi.js');
const { isCheckDay, describeDays } = await import('../src/schedule.js');
const { escapeHtml } = await import('../src/telegram.js');

test('parseDays и describeDays', () => {
  assert.deepEqual([...parseDays('fri,sat,sun')], ['fri', 'sat', 'sun']);
  assert.deepEqual([...parseDays('пт, сб')], ['fri', 'sat']);
  assert.equal(parseDays('all').size, 7);
  assert.throws(() => parseDays('friday,funday'), /funday/);
  assert.equal(describeDays('fri,sat,sun'), 'пт, сб, вс');
  assert.equal(describeDays('all'), 'каждый день');
});

test('проверка форматов кодов', () => {
  assert.ok(isShareCode('CSGO-ZT42K-JxxxA-KxxxB-5xxxC-Oixxx'));
  assert.ok(!isShareCode('CSGO-ZT42K-Jxxxx'));
  assert.ok(!isShareCode('CSGO-0T42K-JxxxA-KxxxB-5xxxC-Oixxx'), 'ноль не входит в алфавит Valve');
  assert.ok(isAuthCode('AB12-CD34E-FG56'));
  assert.ok(!isAuthCode('AB12-CD34-FG56'));
  assert.ok(isApiKey('0123456789ABCDEF0123456789abcdef'));
  assert.ok(!isApiKey('0123456789ABCDEF'));
  assert.ok(isGoogleClientId('123456789012-abcdefghijk.apps.googleusercontent.com'));
});

test('parseSteamProfile понимает ссылки и SteamID64', () => {
  assert.deepEqual(parseSteamProfile('https://steamcommunity.com/profiles/76561198000000005/'), { steamId: '76561198000000005' });
  assert.deepEqual(parseSteamProfile('steamcommunity.com/id/s1mple'), { vanity: 's1mple' });
  assert.deepEqual(parseSteamProfile('76561198000000005'), { steamId: '76561198000000005' });
  assert.equal(parseSteamProfile('привет'), null);
});

test('extractMapName находит карту в заголовке демки', () => {
  const header = Buffer.concat([
    Buffer.from('PBDEMS2\0'),
    Buffer.from([0x10, 0x20, 0x00, 0x00, 0x01, 0x02]),
    Buffer.from('\x12Valve Counter-Strike 2 eu_north Server\x2a\x09de_mirage\x32\x04csgo', 'latin1'),
  ]);
  assert.equal(extractMapName(header), 'de_mirage');
  assert.equal(extractMapName(Buffer.from('nothing here made_up')), null);
});

test('summarizeMatch достаёт ссылку, счёт и вашу статистику', () => {
  const me = '76561198000000005';
  const myAcc = accountIdFromSteamId64(me);
  const ids = [11, 12, 13, 14, myAcc, 21, 22, 23, 24, 25];
  const match = {
    matchid: '3000000000000000001',
    matchtime: 1765042200, // 2025-12-06 17:30 UTC
    roundstatsall: [
      { reservation: { account_ids: ids }, b_switched_teams: true, team_scores: [0, 0] },
      {
        reservation: { account_ids: ids },
        map: 'http://replay123.valve.net/730/003000000000000000001_0123456789.dem.bz2',
        team_scores: [13, 11],
        kills: [1, 2, 3, 4, 22, 5, 6, 7, 8, 9],
        assists: [0, 0, 0, 0, 5, 0, 0, 0, 0, 0],
        deaths: [0, 0, 0, 0, 14, 0, 0, 0, 0, 0],
        mvps: [0, 0, 0, 0, 4, 0, 0, 0, 0, 0],
        match_duration: 2520,
      },
    ],
  };
  const info = summarizeMatch(match, me);
  assert.equal(info.matchId, '3000000000000000001');
  assert.equal(info.mode, 'Премьер');
  assert.deepEqual(info.score, [13, 11]);
  assert.deepEqual(info.stats, { kills: 22, assists: 5, deaths: 14, mvps: 4 });
  assert.match(info.demoUrl, /\.dem\.bz2$/);
  assert.equal(info.durationSec, 2520);

  const name = buildDemoFileName(info, 'de_mirage', 'Asia/Tashkent');
  assert.equal(name, '2025-12-06_22-30_de_mirage_13-11_premier.dem');
  assert.equal(formatLocalDateTime(info.playedAt, 'Asia/Tashkent'), '06.12.2025 22:30');
});

test('summarizeMatch: напарники и матч без ссылки', () => {
  const info = summarizeMatch({ matchid: '5', matchtime: 0, roundstatsall: [{ reservation: { account_ids: [1, 2, 3, 4, 0, 0, 0, 0, 0, 0] } }] }, null);
  assert.equal(info.mode, 'Напарники');
  assert.equal(info.demoUrl, null);
  assert.equal(info.stats, null);
});

function fakeFetch(responses) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const next = responses.shift();
    return new Response(next.body ? JSON.stringify(next.body) : null, { status: next.status });
  };
  return { impl, calls };
}

test('getAllNewShareCodes идёт по цепочке до конца', async () => {
  const { impl, calls } = fakeFetch([
    { status: 200, body: { result: { nextcode: 'CSGO-BBBBB-BBBBB-BBBBB-BBBBB-BBBBB' } } },
    { status: 200, body: { result: { nextcode: 'CSGO-CCCCC-CCCCC-CCCCC-CCCCC-CCCCC' } } },
    { status: 202, body: { result: { nextcode: 'n/a' } } },
  ]);
  const codes = await getAllNewShareCodes({ apiKey: 'k', steamId: '7656', authCode: 'a', knownCode: 'CSGO-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA', fetchImpl: impl, delayMs: 0 });
  assert.deepEqual(codes, ['CSGO-BBBBB-BBBBB-BBBBB-BBBBB-BBBBB', 'CSGO-CCCCC-CCCCC-CCCCC-CCCCC-CCCCC']);
  assert.match(calls[1], /knowncode=CSGO-BBBBB/);
});

test('getNextShareCode объясняет ошибку 403 по-русски', async () => {
  const { impl } = fakeFetch([{ status: 403 }]);
  await assert.rejects(
    getNextShareCode({ apiKey: 'k', steamId: '7656', authCode: 'a', knownCode: 'x', fetchImpl: impl }),
    /код истории матчей/,
  );
});

test('isCheckDay учитывает часовой пояс', () => {
  const days = parseDays('fri,sat');
  assert.ok(isCheckDay(new Date('2026-12-04T18:30:00Z'), days, 'Asia/Tashkent')); // пт 23:30
  assert.ok(isCheckDay(new Date('2026-12-04T20:00:00Z'), days, 'Asia/Tashkent')); // сб 01:00
  assert.ok(!isCheckDay(new Date('2026-12-06T10:00:00Z'), days, 'Asia/Tashkent')); // вс
});

test('escapeHtml', () => {
  assert.equal(escapeHtml('<a & b>'), '&lt;a &amp; b&gt;');
});
