// Первый вход бот-аккаунта в Steam. Запуск: docker compose run --rm bot node src/login.js
// Спросит код Steam Guard (из почты или приложения), сохранит токен входа и добавит CS2 в библиотеку.
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import SteamUser from 'steam-user';
import SteamTotp from 'steam-totp';
import { config, validateConfig } from './config.js';
import { readState, writeState } from './state.js';
import { explainSteamError } from './steamErrors.js';

const problems = validateConfig('login');
if (problems.length) {
  console.error('\nНе хватает настроек в .env:');
  for (const p of problems) console.error(`  • ${p}`);
  process.exit(1);
}

const rl = readline.createInterface({ input, output });
const client = new SteamUser({ dataDirectory: config.steamDataDir, autoRelogin: false });
const state = await readState();

let tokenSaved;
const tokenPromise = new Promise((resolve) => {
  tokenSaved = resolve;
});

client.on('refreshToken', async (token) => {
  state.refreshToken = token;
  await writeState(state);
  tokenSaved();
});

client.on('steamGuard', async (domain, callback, lastCodeWrong) => {
  if (config.botSharedSecret) {
    if (lastCodeWrong) {
      console.log('Код не подошёл, жду 30 секунд и пробую новый…');
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
    callback(SteamTotp.generateAuthCode(config.botSharedSecret));
    return;
  }
  if (lastCodeWrong) console.log('❌ Код не подошёл. Попробуйте ещё раз.');
  const where = domain
    ? `Steam отправил код на почту (…@${domain}). Введите код из письма: `
    : 'Введите код из мобильного приложения Steam Guard: ';
  const code = (await rl.question(where)).trim().toUpperCase();
  callback(code);
});

client.on('error', (err) => {
  console.error(`\n❌ ${explainSteamError(err)}`);
  rl.close();
  process.exit(1);
});

client.on('loggedOn', async () => {
  console.log('\n✅ Бот-аккаунт вошёл в Steam.');
  try {
    const result = await client.requestFreeLicense([730]);
    const granted = result?.grantedAppIds || [];
    console.log(granted.includes(730) ? '✅ CS2 добавлена в библиотеку бот-аккаунта.' : '✅ CS2 уже есть в библиотеке.');
  } catch (err) {
    console.warn(`⚠️ Не удалось проверить CS2 в библиотеке (${err.message}). Если бот не сможет подключиться к игре — добавьте CS2 в библиотеку бот-аккаунта вручную.`);
  }

  await Promise.race([tokenPromise, new Promise((resolve) => setTimeout(resolve, 15_000))]);
  if (!state.refreshToken) {
    console.error('❌ Steam не выдал токен входа. Попробуйте ещё раз через пару минут.');
    process.exit(1);
  }
  console.log('✅ Вход сохранён. Повторно входить не нужно (примерно полгода).');
  console.log('\nДальше: проверьте настройки командой  docker compose run --rm bot node src/doctor.js');
  client.logOff();
  rl.close();
  setTimeout(() => process.exit(0), 1000);
});

console.log(`Вход в Steam как ${config.botUsername}…`);
client.logOn({
  accountName: config.botUsername,
  password: config.botPassword,
  ...(config.botSharedSecret ? { twoFactorCode: SteamTotp.generateAuthCode(config.botSharedSecret) } : {}),
});
