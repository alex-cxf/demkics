// Все настройки берутся из файла .env (см. .env.example).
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
  return value === undefined ? fallback : String(value).trim();
}

export const config = {
  // Ваш основной аккаунт (только чтение истории матчей)
  steamApiKey: trimmed('STEAM_API_KEY'),
  mySteamId: trimmed('MY_STEAM_ID64'),
  myAuthCode: trimmed('MY_AUTH_CODE'),
  firstShareCode: trimmed('FIRST_SHARE_CODE'),

  // Второй (бот-)аккаунт Steam: через него запрашиваются ссылки на демки
  botUsername: trimmed('STEAM_BOT_USERNAME'),
  botPassword: env.STEAM_BOT_PASSWORD ?? '',
  botSharedSecret: trimmed('STEAM_BOT_SHARED_SECRET'),

  // Telegram
  tgToken: trimmed('TELEGRAM_BOT_TOKEN'),
  tgChatId: trimmed('TELEGRAM_CHAT_ID'),

  // Google Диск через rclone
  rcloneRemote: trimmed('RCLONE_REMOTE', 'gdrive'),
  driveFolder: trimmed('DRIVE_FOLDER', 'CS2 Demos'),
  driveLinkMode: trimmed('DRIVE_LINK_MODE', 'private').toLowerCase(),

  // Расписание
  checkEveryMinutes: Math.max(2, Number(trimmed('CHECK_EVERY_MINUTES', '10')) || 10),
  checkDaysRaw: trimmed('CHECK_DAYS', 'fri,sat,sun'),
  timeZone: trimmed('TZ', 'Asia/Tashkent'),

  dataDir: trimmed('DATA_DIR', '/data'),
};

config.tmpDir = path.join(config.dataDir, 'tmp');
config.steamDataDir = path.join(config.dataDir, 'steam');
config.stateFile = path.join(config.dataDir, 'state.json');

// Valve использует алфавит без похожих символов (нет 0, 1, I, l, g).
const SHARE_CODE_RE = /^CSGO(-[A-HJ-Za-fh-km-z2-9]{5}){5}$/;

export function isShareCode(code) {
  return SHARE_CODE_RE.test(String(code || '').trim());
}

/**
 * Проверяет настройки. Возвращает список понятных сообщений об ошибках (пустой — всё хорошо).
 * scope: 'main' — всё для работы бота, 'login' — только для входа бот-аккаунта.
 */
export function validateConfig(scope = 'main') {
  const problems = [];
  const need = (key, value, hint) => {
    if (!value) problems.push(`${key} не заполнен. ${hint}`);
  };

  if (scope === 'login') {
    need('STEAM_BOT_USERNAME', config.botUsername, 'Логин второго (бот-)аккаунта Steam.');
    need('STEAM_BOT_PASSWORD', config.botPassword, 'Пароль второго (бот-)аккаунта Steam.');
    return problems;
  }

  need('STEAM_API_KEY', config.steamApiKey, 'Ключ Steam Web API (steamcommunity.com/dev/apikey).');
  need('MY_STEAM_ID64', config.mySteamId, 'SteamID64 вашего основного аккаунта (17 цифр).');
  need('MY_AUTH_CODE', config.myAuthCode, 'Код аутентификации истории матчей.');
  need('FIRST_SHARE_CODE', config.firstShareCode, 'Share-код последнего сыгранного матча.');
  need('TELEGRAM_BOT_TOKEN', config.tgToken, 'Токен бота от @BotFather.');
  need('TELEGRAM_CHAT_ID', config.tgChatId, 'Ваш chat id (команда: node src/doctor.js покажет его).');

  if (config.mySteamId && !/^7656\d{13}$/.test(config.mySteamId)) {
    problems.push('MY_STEAM_ID64 должен состоять из 17 цифр и начинаться с 7656.');
  }
  if (config.firstShareCode && !isShareCode(config.firstShareCode)) {
    problems.push('FIRST_SHARE_CODE должен выглядеть так: CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx');
  }
  if (!['private', 'public'].includes(config.driveLinkMode)) {
    problems.push('DRIVE_LINK_MODE может быть только private или public.');
  }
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
