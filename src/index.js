// Главный процесс: слушает Telegram (настройка и команды) и по расписанию проверяет новые матчи.
import { config, validateConfig, parseDays } from './config.js';
import { readState, settings, isSetupComplete } from './state.js';
import { isCheckDay, describeDays } from './schedule.js';
import { runCheck } from './worker.js';
import { getMe, sendMessage, startPolling } from './telegram.js';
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
  const me = await getMe();
  log.info(`Telegram-бот @${me.username} запущен. Проверка: ${describeDays(config.checkDaysRaw)}, каждые ${config.checkEveryMinutes} мин (${config.timeZone}).`);

  const state = await readState();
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
