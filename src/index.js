// Главный процесс: слушает Telegram (настройка и команды) и по расписанию проверяет новые матчи.
import { config, validateConfig, parseDays } from './config.js';
import { readState, writeState, settings, isSetupComplete } from './state.js';
import { isCheckDay, describeDays } from './schedule.js';
import { runCheck } from './worker.js';
import { sendMessage, startPolling, logOutFromCloud, waitForApi } from './telegram.js';
import { onMessage, continueSetup } from './bot.js';
import { log } from './log.js';

const problems = validateConfig();
if (problems.length) {
  console.error('\nНе хватает настроек в файле .env:\n');
  for (const p of problems) console.error(`  • ${p}`);
  console.error('');
  process.exit(1);
}

const days = parseDays(config.checkDaysRaw);

async function tick() {
  const state = await readState();
  if (!isSetupComplete(state)) return;
  if (!isCheckDay(new Date(), days, config.timeZone)) return;
  await runCheck();
}

async function main() {
  const state = await readState();

  if (config.useLocalApi && !state.tgMovedToLocal) {
    // Один раз: переводим бота с облака Telegram на свой сервер Bot API (файлы до 2 ГБ).
    log.info('Перевожу бота на свой сервер Telegram Bot API…');
    await logOutFromCloud();
    state.tgMovedToLocal = true;
    await writeState(state);
  }
  const me = await waitForApi();
  log.info(`Telegram-бот @${me.username} запущен${config.useLocalApi ? ' (свой сервер Bot API, файлы до 2 ГБ)' : ''}. Проверка: ${describeDays(config.checkDaysRaw)}, каждые ${config.checkEveryMinutes} мин (${config.timeZone}).`);

  const { chatId } = settings(state);
  startPolling(onMessage);

  if (!chatId) {
    log.info(`Откройте https://t.me/${me.username} и нажмите «Старт» — бот проведёт настройку.`);
  } else if (!isSetupComplete(state)) {
    log.info('Настройка не завершена — продолжаю в Telegram.');
    await sendMessage('🔄 Бот перезапустился. Продолжим настройку:', chatId).catch(() => {});
    await continueSetup();
  } else {
    await sendMessage('🟢 Бот демок CS2 запущен. /status — состояние, /check — проверить сейчас.', chatId).catch((err) =>
      log.warn('Telegram:', err.message),
    );
  }

  await tick().catch((err) => log.error(err.message));
  setInterval(() => {
    tick().catch((err) => log.error(err.message));
  }, config.checkEveryMinutes * 60 * 1000);
}

process.on('unhandledRejection', (err) => log.error('Необработанная ошибка:', err?.message || err));
process.on('SIGTERM', () => {
  log.info('Остановка бота.');
  process.exit(0);
});

main().catch((err) => {
  log.error(err?.message || err);
  process.exit(1);
});
