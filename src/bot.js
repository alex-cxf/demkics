// Общение с владельцем в Telegram: мастер настройки и команды.
import { config, isApiKey, isAuthCode, isShareCode, parseSteamProfile, isGoogleClientId } from './config.js';
import { readState, writeState, settings, isSetupComplete } from './state.js';
import { sendMessage, deleteMessage, escapeHtml } from './telegram.js';
import { resolveVanity, getPersonaName, getNextShareCode, SteamApiError } from './steamApi.js';
import { loginWithPassword } from './steamLogin.js';
import { startDeviceLogin, waitForDeviceLogin, ensureFolder, freeSpace, GoogleAuthError } from './googleDrive.js';
import { runCheck, statusText } from './worker.js';
import { describeDays } from './schedule.js';
import { log } from './log.js';

const CANCELLED = 'Вход отменён.';
const AUTH_PAGE = 'https://help.steampowered.com/en/wizard/HelpWithGameIssue/?appid=730&issueid=128';

// Что бот ждёт от пользователя прямо сейчас (в памяти: после перезапуска мастер продолжит с первого незаполненного шага).
const flow = {
  awaiting: null, // 'apiKey' | 'profile' | 'authCode' | 'shareCode' | 'botUsername' | 'botPassword' | 'steamGuard' | 'googleClient' | null
  busy: null, // 'steamLogin' | 'googleLogin' | null
  guardResolve: null,
  guardReject: null,
  googleAbort: null,
};

const HELP = [
  '<b>Команды</b>',
  '/check — проверить новые матчи сейчас',
  '/status — состояние бота',
  '/setup — изменить настройки',
].join('\n');

const SETUP_MENU = [
  '<b>Что настроить заново?</b>',
  '/steamkey — ключ Steam Web API',
  '/profile — ваш профиль Steam',
  '/authcode — код истории матчей',
  '/sharecode — начать с другого матча',
  '/botaccount — войти бот-аккаунтом заново',
  '/google — переподключить Google Диск',
  '/googleclient — другой ключ Google Cloud',
  '/cancel — отменить текущий шаг',
].join('\n');

const PROMPTS = {
  apiKey: () => [
    '<b>Шаг 1 из 6. Ключ Steam Web API</b>',
    '',
    'На <b>основном</b> аккаунте откройте https://steamcommunity.com/dev/apikey',
    '• в поле домена напишите <code>localhost</code>',
    '• отметьте согласие и нажмите <b>Register</b>',
    '• подтвердите в мобильном приложении Steam',
    '',
    'Пришлите сюда ключ (32 символа). Сообщение с ключом я сразу удалю.',
  ].join('\n'),
  profile: () => [
    '<b>Шаг 2 из 6. Ваш профиль Steam</b>',
    '',
    'Пришлите ссылку на профиль основного аккаунта, например',
    '<code>https://steamcommunity.com/id/имя</code> или <code>https://steamcommunity.com/profiles/7656…</code>',
  ].join('\n'),
  authCode: () => [
    '<b>Шаг 3 из 6. Код истории матчей</b>',
    '',
    `Откройте ${AUTH_PAGE}`,
    'Раздел <b>Access to Your Match History</b>: если кода нет — нажмите <b>Create Authentication Code</b>.',
    '',
    'Пришлите код вида <code>AAAA-AAAAA-AAAA</code>. Сообщение я удалю.',
  ].join('\n'),
  shareCode: () => [
    '<b>Шаг 4 из 6. Код последнего матча</b>',
    '',
    'Он есть на той же странице Steam, или в игре: <b>Смотреть → Ваши матчи → самый свежий матч → «Копировать код матча»</b>.',
    '',
    'Пришлите код вида <code>CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx</code>. С этого матча бот и начнёт.',
  ].join('\n'),
  botUsername: () => [
    '<b>Шаг 5 из 6. Второй аккаунт Steam (бот)</b>',
    '',
    'Через него бот получает ссылки на демки. Prime не нужен, CS2 я добавлю сам.',
    'Пришлите <b>логин</b> этого аккаунта.',
  ].join('\n'),
  botPassword: () => 'Теперь <b>пароль</b> бот-аккаунта. Я войду один раз и сразу удалю сообщение — пароль нигде не сохраняется.',
  googleClient: () => [
    '<b>Шаг 6 из 6. Google Диск</b>',
    '',
    'Нужен ключ из Google Cloud (тип клиента <b>TVs and Limited Input devices</b>, с включённым Google Drive API).',
    'Пришлите <b>Client ID</b> и <b>Client secret</b> — можно одним сообщением. Сообщение я удалю.',
  ].join('\n'),
};

async function owner() {
  return settings(await readState()).chatId;
}

async function say(html) {
  const chatId = await owner();
  return sendMessage(html, chatId).catch((err) => log.warn('Telegram:', err.message));
}

/** Первый незаполненный шаг настройки. */
function nextStep(state) {
  const s = settings(state);
  if (!s.apiKey) return 'apiKey';
  if (!s.steamId) return 'profile';
  if (!s.authCode) return 'authCode';
  if (!s.firstShareCode) return 'shareCode';
  if (!s.steamRefreshToken) return state.steam.botUsername ? 'botPassword' : 'botUsername';
  if (!s.googleClientId || !s.googleClientSecret) return 'googleClient';
  if (!s.googleRefreshToken) return 'googleLogin';
  return 'done';
}

/** Спросить следующее или запустить автоматический шаг. */
export async function continueSetup() {
  const state = await readState();
  if (flow.busy) return;
  const step = nextStep(state);
  if (step === 'googleLogin') {
    flow.awaiting = null;
    startGoogleLogin();
    return;
  }
  if (step === 'done') {
    flow.awaiting = null;
    return;
  }
  flow.awaiting = step;
  await say(PROMPTS[step]());
}

async function finishSetup() {
  await say([
    '🎉 <b>Настройка завершена!</b>',
    '',
    `Бот проверяет новые матчи (${describeDays(config.checkDaysRaw)}) каждые ${config.checkEveryMinutes} мин и присылает сюда ссылку на демку.`,
    'Сейчас загружу ваш последний матч, чтобы проверить всю цепочку…',
    '',
    HELP,
  ].join('\n'));
  const result = await runCheck({ manual: true });
  await say(result);
}

// ── Шаги, которые идут в фоне ──

let loginSeq = 0;

/** Прервать идущий вход бот-аккаунта (например, по /cancel или /botaccount). */
function cancelSteamLogin() {
  if (flow.busy !== 'steamLogin') return;
  loginSeq += 1; // старый вход больше ничего не меняет в flow
  const reject = flow.guardReject;
  flow.busy = null;
  flow.awaiting = null;
  flow.guardResolve = null;
  flow.guardReject = null;
  reject?.(new Error(CANCELLED));
}

function startSteamLogin(password) {
  const id = ++loginSeq;
  const current = () => id === loginSeq;
  flow.busy = 'steamLogin';
  flow.awaiting = null;
  (async () => {
    const state = await readState();
    const username = state.steam.botUsername;
    await say('⏳ Вхожу в Steam бот-аккаунтом…');
    try {
      const result = await loginWithPassword({
        username,
        password,
        askCode: (domain, lastCodeWrong) => new Promise((resolve, reject) => {
          if (!current()) {
            reject(new Error(CANCELLED));
            return;
          }
          flow.awaiting = 'steamGuard';
          flow.guardResolve = resolve;
          flow.guardReject = reject;
          const prefix = lastCodeWrong ? '❌ Код не подошёл — дождитесь нового и пришлите ещё раз.\n\n' : '';
          say(domain
            ? `${prefix}🔑 Steam отправил код на почту бот-аккаунта (…@${escapeHtml(domain)}). Пришлите его сюда (5 символов).`
            : `${prefix}🔑 Нужен код Steam Guard бот-аккаунта: приложение Steam → переключитесь на бот-аккаунт → значок щита. Пришлите 5 символов сюда.\n\nЗапрос «Подтвердить вход» в приложении здесь не поможет — нужен именно код.`);
        }),
      });
      if (!current()) return;
      state.steam.refreshToken = result.refreshToken;
      if (!state.steam.botUsername) state.steam.botUsername = username;
      await writeState(state);
      await say(`✅ Бот-аккаунт вошёл в Steam.${result.csLicenseAdded ? ' CS2 добавлена в его библиотеку.' : ''}`);
    } catch (err) {
      if (!current() || err.message === CANCELLED) return;
      await say(`❌ ${escapeHtml(err.message)}`);
      if (err.badPassword) {
        state.steam.botUsername = null;
        await writeState(state);
      }
    } finally {
      if (current()) {
        flow.busy = null;
        flow.awaiting = null;
        flow.guardResolve = null;
        flow.guardReject = null;
      }
    }
    if (current()) await afterStep();
  })();
}

function startGoogleLogin() {
  flow.busy = 'googleLogin';
  const abort = new AbortController();
  flow.googleAbort = abort;
  (async () => {
    const state = await readState();
    const s = settings(state);
    try {
      const device = await startDeviceLogin(s.googleClientId);
      await say([
        '🔗 <b>Подключение Google Диска</b>',
        '',
        `1. Откройте ${escapeHtml(device.url)}`,
        `2. Введите код: <code>${escapeHtml(device.userCode)}</code>`,
        '3. Выберите аккаунт, где Диск на 5 ТБ, и нажмите «Разрешить».',
        '   Если Google напишет «приложение не проверено» — «Дополнительно» → «Перейти».',
        '',
        'Жду до 30 минут.',
      ].join('\n'));
      const refreshToken = await waitForDeviceLogin({ ...device, clientId: s.googleClientId, clientSecret: s.googleClientSecret }, { signal: abort.signal });
      state.google.refreshToken = refreshToken;
      state.google.folderId = null;
      await writeState(state);
      await ensureFolder();
      const free = await freeSpace();
      await say(`✅ Google Диск подключён. Демки будут в папке «${escapeHtml(config.driveFolder)}».${free ? ` Свободно: ${(free / 1024 ** 4).toFixed(2)} ТБ.` : ''}`);
    } catch (err) {
      if (abort.signal.aborted) return; // отменено командой или запущено заново — молча выходим
      const text = err instanceof GoogleAuthError ? err.message : `Не получилось подключить Google Диск: ${err.message}`;
      await say(`❌ ${escapeHtml(text)}\n\n/google — попробовать ещё раз, /googleclient — ввести другой ключ.`);
      if (/Client ID|Client secret/.test(text)) {
        state.google.clientId = null;
        state.google.clientSecret = null;
        await writeState(state);
      }
      if (flow.googleAbort === abort) {
        flow.busy = null;
        flow.googleAbort = null;
      }
      return;
    }
    if (flow.googleAbort === abort) {
      flow.busy = null;
      flow.googleAbort = null;
    }
    await afterStep();
  })();
}

async function afterStep() {
  const state = await readState();
  if (isSetupComplete(state)) {
    if (!state.setupDoneAt) {
      state.setupDoneAt = Date.now();
      await writeState(state);
      await finishSetup();
    }
    return;
  }
  await continueSetup();
}

// ── Ввод на шагах мастера ──

async function handleInput(step, text, msg) {
  const state = await readState();
  const chatId = msg.chat.id;
  const value = text.trim();

  switch (step) {
    case 'apiKey': {
      await deleteMessage(chatId, msg.message_id);
      if (!isApiKey(value)) return say('Ключ должен быть из 32 символов (цифры и буквы A–F). Пришлите ещё раз.');
      try {
        await resolveVanity({ apiKey: value, vanity: 'gabelogannewell' });
      } catch (err) {
        return say(`❌ ${escapeHtml(err.message)} Пришлите ключ ещё раз.`);
      }
      state.steam.apiKey = value;
      await writeState(state);
      await say('✅ Ключ принят (сообщение удалено).');
      break;
    }
    case 'profile': {
      const parsed = parseSteamProfile(value);
      if (!parsed) return say('Не похоже на ссылку на профиль Steam. Пример: https://steamcommunity.com/id/имя');
      const { apiKey } = settings(state);
      let { steamId } = parsed;
      try {
        if (!steamId) steamId = await resolveVanity({ apiKey, vanity: parsed.vanity });
        if (!steamId) return say('Steam не нашёл такой профиль. Проверьте ссылку.');
        const name = await getPersonaName({ apiKey, steamId });
        state.steam.steamId = steamId;
        await writeState(state);
        await say(`✅ Профиль: <b>${escapeHtml(name || steamId)}</b>`);
      } catch (err) {
        return say(`❌ ${escapeHtml(err.message)}`);
      }
      break;
    }
    case 'authCode': {
      await deleteMessage(chatId, msg.message_id);
      if (!isAuthCode(value)) return say('Код должен выглядеть так: AAAA-AAAAA-AAAA. Пришлите ещё раз.');
      state.steam.authCode = value.toUpperCase();
      await writeState(state);
      await say('✅ Код принят (сообщение удалено).');
      break;
    }
    case 'shareCode': {
      if (!isShareCode(value)) return say('Код матча должен выглядеть так: CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx');
      const s = settings(state);
      try {
        await getNextShareCode({ apiKey: s.apiKey, steamId: s.steamId, authCode: s.authCode, knownCode: value });
      } catch (err) {
        if (err instanceof SteamApiError && /403/.test(err.message)) {
          state.steam.authCode = null;
          await writeState(state);
          await say('❌ Steam не принял код истории матчей. Возможно, он сброшен или скопирован не полностью.');
          break; // continueSetup спросит код заново
        }
        if (err instanceof SteamApiError && /412/.test(err.message)) {
          return say('❌ Steam не принял этот код матча: он не с вашего аккаунта или слишком старый. Пришлите код самого свежего матча.');
        }
        await say(`⚠️ Не удалось проверить код (${escapeHtml(err.message)}), сохраняю как есть.`);
      }
      state.steam.firstShareCode = value;
      state.lastShareCode = null;
      await writeState(state);
      await say('✅ Код матча принят.');
      break;
    }
    case 'botUsername': {
      if (!/^[A-Za-z0-9_]{3,64}$/.test(value)) return say('Логин Steam состоит из латинских букв, цифр и «_». Пришлите ещё раз.');
      state.steam.botUsername = value;
      await writeState(state);
      break;
    }
    case 'botPassword': {
      await deleteMessage(chatId, msg.message_id);
      startSteamLogin(text); // пароль не обрезаем: пробелы могут быть его частью
      return null;
    }
    case 'steamGuard': {
      if (!/^[A-Za-z0-9]{5}$/.test(value)) return say('Код Steam Guard — 5 латинских букв и цифр. Пришлите ещё раз.');
      const resolve = flow.guardResolve;
      flow.awaiting = null;
      flow.guardResolve = null;
      if (resolve) resolve(value.toUpperCase());
      return say('⏳ Проверяю код…');
    }
    case 'googleClient': {
      await deleteMessage(chatId, msg.message_id);
      const id = value.match(/[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com/i)?.[0];
      const secret = value.match(/GOCSPX-[A-Za-z0-9_-]{10,}/)?.[0];
      if (id) state.google.clientId = id;
      if (secret) state.google.clientSecret = secret;
      if (!id && !secret) {
        return say('Не нашёл ни Client ID (…apps.googleusercontent.com), ни Client secret (GOCSPX-…). Пришлите ещё раз.');
      }
      state.google.refreshToken = null;
      await writeState(state);
      const s = settings(state);
      if (!isGoogleClientId(s.googleClientId)) return say('✅ Client secret принят. Теперь пришлите Client ID (…apps.googleusercontent.com).');
      if (!s.googleClientSecret) return say('✅ Client ID принят. Теперь пришлите Client secret (GOCSPX-…).');
      await say('✅ Ключ Google принят (сообщение удалено).');
      break;
    }
    default:
      return null;
  }
  flow.awaiting = null;
  return afterStep();
}

// ── Команды ──

async function resetAndContinue(mutate, note) {
  if (flow.busy === 'steamLogin') cancelSteamLogin();
  const state = await readState();
  mutate(state);
  state.setupDoneAt = null;
  await writeState(state);
  if (note) await say(note);
  await continueSetup();
}

async function handleCommand(command) {
  const state = await readState();
  switch (command) {
    case '/start':
    case '/help':
      if (isSetupComplete(state)) return say(`👋 Бот работает.\n\n${HELP}`);
      if (flow.busy || flow.awaiting) return say('Настройка продолжается — ответьте на последний вопрос выше. /cancel — начать шаг заново.');
      return continueSetup();
    case '/status':
      return say(await statusText());
    case '/check':
      if (!isSetupComplete(state)) {
        await say('Сначала завершим настройку.');
        return continueSetup();
      }
      await say('🔎 Проверяю новые матчи…');
      return say(await runCheck({ manual: true }));
    case '/setup':
      return say(SETUP_MENU);
    case '/cancel':
      cancelSteamLogin();
      flow.googleAbort?.abort();
      flow.awaiting = null;
      flow.busy = null;
      return say('Отменено. /start — продолжить настройку.');
    case '/steamkey':
      return resetAndContinue((s) => { s.steam.apiKey = null; });
    case '/profile':
      return resetAndContinue((s) => { s.steam.steamId = null; });
    case '/authcode':
      return resetAndContinue((s) => { s.steam.authCode = null; });
    case '/sharecode':
      return resetAndContinue((s) => { s.steam.firstShareCode = null; s.lastShareCode = null; }, 'Бот начнёт цепочку матчей заново с кода, который вы пришлёте.');
    case '/botaccount':
      cancelSteamLogin();
      return resetAndContinue((s) => { s.steam.refreshToken = null; s.steam.botUsername = null; });
    case '/google':
      flow.googleAbort?.abort();
      flow.busy = null;
      return resetAndContinue((s) => { s.google.refreshToken = null; });
    case '/googleclient':
      flow.googleAbort?.abort();
      flow.busy = null;
      return resetAndContinue((s) => { s.google.clientId = null; s.google.clientSecret = null; s.google.refreshToken = null; });
    default:
      return say(`Не знаю такую команду.\n\n${HELP}`);
  }
}

/** Входящее сообщение из Telegram. */
export async function onMessage(msg) {
  if (msg.chat?.type !== 'private') return;
  const chatId = String(msg.chat.id);
  const text = String(msg.text || '');
  const state = await readState();
  const current = settings(state).chatId;

  // Первый, кто нажал /start, становится владельцем бота.
  if (!current) {
    if (!text.startsWith('/start')) {
      await sendMessage('Нажмите /start, чтобы начать настройку.', chatId);
      return;
    }
    state.chatId = chatId;
    await writeState(state);
    log.info(`Бот привязан к чату ${chatId}.`);
    await sendMessage('👋 Привет! Я буду присылать сюда демки ваших матчей CS2.\n\nНастройка займёт 5–10 минут: я задам 6 вопросов. Сообщения с ключами и паролем буду сразу удалять.', chatId);
    await continueSetup();
    return;
  }
  if (chatId !== String(current)) return; // чужим не отвечаем

  if (text.startsWith('/')) {
    const command = text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    await handleCommand(command);
    return;
  }
  if (flow.awaiting) {
    await handleInput(flow.awaiting, text, msg);
    return;
  }
  if (flow.busy) {
    await say('⏳ Подождите, заканчиваю предыдущий шаг…');
    return;
  }
  if (!isSetupComplete(state)) {
    await continueSetup();
    return;
  }
  await say(HELP);
}

/** Только для тестов. */
export function flowStateForTests() {
  return flow;
}
