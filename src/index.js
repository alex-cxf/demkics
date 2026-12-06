// Главный процесс: по расписанию проверяет новые матчи и слушает команды в Telegram.
import { config, validateConfig, parseDays } from './config.js';
import { readState } from './state.js';
import { isCheckDay } from './schedule.js';
import { runCheck, statusText } from './worker.js';
import { sendMessage, startCommandLoop } from './telegram.js';
import { log } from './log.js';

const problems = validateConfig('main');
if (problems.length) {
  console.error('\nНе хватает настроек в файле .env:\n');
  for (const p of problems) console.error(`  • ${p}`);
  console.error('\nИсправьте .env и запустите снова. Проверка настроек: docker compose run --rm bot node src/doctor.js\n');
  process.exit(1);
}

const days = parseDays(config.checkDaysRaw);

async function tick() {
  if (!isCheckDay(new Date(), days, config.timeZone)) return;
  await runCheck();
}

async function main() {
  const state = await readState();
  log.info(`Бот запущен. Проверка: ${config.checkDaysRaw}, каждые ${config.checkEveryMinutes} мин (${config.timeZone}).`);
  if (!state.refreshToken) {
    log.warn('Бот-аккаунт Steam ещё не вошёл. Выполните: docker compose run --rm bot node src/login.js');
  }

  startCommandLoop({
    check: () => runCheck({ manual: true }),
    status: () => statusText(),
  });

  await sendMessage('🟢 Бот демок CS2 запущен. /status — состояние, /check — проверить сейчас.').catch((err) =>
    log.warn('Telegram:', err.message),
  );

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
