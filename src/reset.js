// Начать цепочку матчей заново с FIRST_SHARE_CODE из .env.
// Нужно, если Steam пишет «не принял share-код (412)». Вход в Steam и список загруженных демок сохраняются.
// Запуск: docker compose run --rm bot node src/reset.js
import { config, isShareCode } from './config.js';
import { readState, writeState } from './state.js';

if (!isShareCode(config.firstShareCode)) {
  console.error('❌ Сначала вставьте в .env свежий FIRST_SHARE_CODE (CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx).');
  process.exit(1);
}
const state = await readState();
state.lastShareCode = null;
state.lastError = null;
await writeState(state);
console.log(`✅ Готово. Бот начнёт с матча ${config.firstShareCode}. Перезапустите: docker compose up -d`);
