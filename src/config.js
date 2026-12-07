// Настройки из .env. Обязателен только TELEGRAM_BOT_TOKEN — всё остальное бот спросит в Telegram.
import path from 'node:path';

const env = process.env;

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const DAY_ALIASES = {
  sun: 'sun', sunday: 'sun', вс: 'sun', воскресенье: 'sun',
  mon: 'mon', monday: 'mon', пн: 'mon', понедельник: 'mon',
  tue: 'tue', tuesday: 'tue', вт: 'tue', вторник: 'tue',
  wed: 'wed', wednesday: 'wed', ср: 'wed', среда: 'wed',
  thu: 'thu', thursday: 'thu', чт: 'thu', четверг: 'thu',
  fri: 'fri', friday: 'fri', пт: 'fri', пятница: 'fri',
  sat: 'sat', saturday: 'sat', сб: 'sat', суббота: 'sat',
};

/** "fri,sat,sun" или "all" → Set с днями недели ('fri', 'sat', ...). */
export function parseDays(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw === 'all' || raw === 'каждый день' || raw === '*') return new Set(DAY_NAMES);
  const days = new Set();
  for (const part of raw.split(/[\s,;]+/).filter(Boolean)) {
    const day = DAY_ALIASES[part];
    if (!day) throw new Error(`CHECK_DAYS: непонятный день «${part}». Пример: fri,sat,sun или all`);
    days.add(day);
  }
  return days;
}

function trimmed(name, fallback = '') {
  const value = env[name];
  return value === undefined || value === '' ? fallback : String(value).trim();
}

export const config = {
  tgToken: trimmed('TELEGRAM_BOT_TOKEN'),

  // Свой сервер Telegram Bot API: с ним бот отправляет файлы до 2 ГБ (обычный бот — только до 50 МБ).
  // Ключи берутся на my.telegram.org → API development tools.
  tgApiId: trimmed('TELEGRAM_API_ID'),
  tgApiHash: trimmed('TELEGRAM_API_HASH'),
  tgLocalApiUrl: trimmed('TELEGRAM_LOCAL_API_URL', 'http://telegram-api:8081'),

  // Необязательные значения: если заданы в .env, бот не будет их спрашивать.
  envOverrides: {
    chatId: trimmed('TELEGRAM_CHAT_ID'),
    apiKey: trimmed('STEAM_API_KEY'),
    steamId: trimmed('MY_STEAM_ID64'),
    authCode: trimmed('MY_AUTH_CODE'),
    firstShareCode: trimmed('FIRST_SHARE_CODE'),
  },

  checkEveryMinutes: Math.max(2, Number(trimmed('CHECK_EVERY_MINUTES', '10')) || 10),
  checkDaysRaw: trimmed('CHECK_DAYS', 'fri,sat,sun'),
  timeZone: trimmed('TZ', 'Asia/Tashkent'),

  dataDir: trimmed('DATA_DIR', '/data'),
};

config.useLocalApi = Boolean(config.tgApiId && config.tgApiHash);
config.tmpDir = path.join(config.dataDir, 'tmp');
config.steamDataDir = path.join(config.dataDir, 'steam');
config.stateFile = path.join(config.dataDir, 'state.json');

// ── Проверка форматов ──

// Valve использует алфавит без похожих символов (нет 0, 1, I, l, g).
const SHARE_CODE_RE = /^CSGO(-[A-HJ-Za-fh-km-z2-9]{5}){5}$/;

export function isShareCode(code) {
  return SHARE_CODE_RE.test(String(code || '').trim());
}

/** Код аутентификации истории матчей: AAAA-AAAAA-AAAA */
export function isAuthCode(code) {
  return /^[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/i.test(String(code || '').trim());
}

/** Ключ Steam Web API: 32 шестнадцатеричных символа */
export function isApiKey(key) {
  return /^[A-F0-9]{32}$/i.test(String(key || '').trim());
}

export function isSteamId64(id) {
  return /^7656\d{13}$/.test(String(id || '').trim());
}

/**
 * Разбирает ссылку на профиль Steam или SteamID64.
 * → { steamId } | { vanity } | null
 */
export function parseSteamProfile(input) {
  const text = String(input || '').trim();
  if (isSteamId64(text)) return { steamId: text };
  const profiles = text.match(/steamcommunity\.com\/profiles\/(7656\d{13})/i);
  if (profiles) return { steamId: profiles[1] };
  const vanity = text.match(/steamcommunity\.com\/id\/([A-Za-z0-9_-]{2,64})/i);
  if (vanity) return { vanity: vanity[1] };
  return null;
}


/** Проблемы с .env, из-за которых бот не может стартовать. */
export function validateConfig() {
  const problems = [];
  if (!config.tgToken) problems.push('TELEGRAM_BOT_TOKEN не заполнен — это токен вашего бота от @BotFather.');
  else if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(config.tgToken)) problems.push('TELEGRAM_BOT_TOKEN выглядит неправильно. Пример: 123456789:AAE…');
  if (config.tgApiId && !/^\d{3,12}$/.test(config.tgApiId)) problems.push('TELEGRAM_API_ID — это число (api_id с my.telegram.org).');
  if (config.tgApiHash && !/^[a-f0-9]{32}$/i.test(config.tgApiHash)) problems.push('TELEGRAM_API_HASH — 32 символа (api_hash с my.telegram.org).');
  try {
    parseDays(config.checkDaysRaw);
  } catch (err) {
    problems.push(err.message);
  }
  try {
    new Intl.DateTimeFormat('ru-RU', { timeZone: config.timeZone });
  } catch {
    problems.push(`TZ: неизвестный часовой пояс «${config.timeZone}». Пример: Asia/Tashkent`);
  }
  return problems;
}
