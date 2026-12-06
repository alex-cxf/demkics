// Проверка настроек: docker compose run --rm bot node src/doctor.js
// Ничего не скачивает и не загружает, только проверяет доступы и показывает, что исправить.
import { config, validateConfig } from './config.js';
import { readState } from './state.js';
import { getNextShareCode } from './steamApi.js';
import { checkDrive } from './drive.js';
import { getMe, recentChats, sendMessage } from './telegram.js';

const ok = (text) => console.log(`  ✅ ${text}`);
const bad = (text) => console.log(`  ❌ ${text}`);
const info = (text) => console.log(`  ℹ️  ${text}`);
let failures = 0;
const fail = (text) => {
  failures += 1;
  bad(text);
};

const formatGb = (bytes) => `${(bytes / 1024 ** 4 >= 1 ? `${(bytes / 1024 ** 4).toFixed(2)} ТБ` : `${(bytes / 1024 ** 3).toFixed(1)} ГБ`)}`;

console.log('\n1. Файл .env');
const problems = validateConfig('main');
if (problems.length) problems.forEach(fail);
else ok('Все обязательные поля заполнены.');

console.log('\n2. Telegram');
if (!config.tgToken) {
  fail('TELEGRAM_BOT_TOKEN пустой.');
} else {
  try {
    const me = await getMe();
    ok(`Бот найден: @${me.username}`);
    if (!config.tgChatId) {
      const chats = await recentChats();
      if (chats.size) {
        info('Нашёл чаты, которые писали боту. Ваш chat id — один из этих:');
        for (const [id, name] of chats) console.log(`       ${id}  ${name}`);
        info('Вставьте его в .env → TELEGRAM_CHAT_ID и запустите проверку снова.');
      } else {
        info(`Напишите своему боту @${me.username} любое сообщение (например /start) и запустите проверку снова — я покажу ваш chat id.`);
      }
    } else {
      await sendMessage('✅ Проверка связи: бот демок CS2 может писать вам в Telegram.');
      ok('Тестовое сообщение отправлено — проверьте Telegram.');
    }
  } catch (err) {
    fail(err.message);
  }
}

console.log('\n3. История матчей Steam (основной аккаунт)');
const state = await readState();
if (config.steamApiKey && config.mySteamId && config.myAuthCode && config.firstShareCode) {
  try {
    const next = await getNextShareCode({
      apiKey: config.steamApiKey,
      steamId: config.mySteamId,
      authCode: config.myAuthCode,
      knownCode: state.lastShareCode || config.firstShareCode,
    });
    ok('Steam Web API принимает ваш ключ и код аутентификации.');
    info(next ? `Есть новый матч после последнего известного: ${next}` : 'Новых матчей после последнего известного пока нет — это нормально.');
  } catch (err) {
    fail(err.message);
  }
} else {
  info('Пропускаю: заполните STEAM_API_KEY, MY_STEAM_ID64, MY_AUTH_CODE и FIRST_SHARE_CODE.');
}

console.log('\n4. Бот-аккаунт Steam');
if (state.refreshToken) ok('Вход сохранён.');
else fail('Бот-аккаунт ещё не вошёл. Выполните: docker compose run --rm bot node src/login.js');

console.log('\n5. Google Диск (rclone)');
try {
  const drive = await checkDrive();
  ok(`Подключение «${config.rcloneRemote}» работает, папка «${config.driveFolder}» готова.`);
  if (drive.free != null) info(`Свободно на Диске: ${formatGb(drive.free)}`);
} catch (err) {
  fail(err.message);
}

console.log(failures ? `\nНужно исправить: ${failures}. После исправления запустите проверку снова.\n` : '\n🎉 Всё готово! Запускайте бота: docker compose up -d --build\n');
process.exit(failures ? 1 : 0);
