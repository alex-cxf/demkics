// Telegram Bot API: отправка сообщений и простые команды (/check, /status, /id).
import { config } from './config.js';
import { log } from './log.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function call(method, payload, { timeoutMs = 30_000, token = config.tgToken } = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error(`Telegram ответил ${res.status}`);
  }
  if (!body.ok) {
    if (body.error_code === 401) throw new Error('Неверный TELEGRAM_BOT_TOKEN.');
    if (body.error_code === 400 && /chat not found/i.test(body.description)) {
      throw new Error('Telegram не знает этот чат: напишите своему боту /start и проверьте TELEGRAM_CHAT_ID.');
    }
    throw new Error(`Telegram: ${body.description}`);
  }
  return body.result;
}

export async function sendMessage(html, chatId = config.tgChatId) {
  if (!config.tgToken || !chatId) {
    log.warn('Telegram не настроен, сообщение не отправлено:', html.replace(/<[^>]+>/g, ''));
    return;
  }
  // Telegram ограничивает сообщение 4096 символами.
  const text = html.length > 4000 ? `${html.slice(0, 3990)}…` : html;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
      return;
    } catch (err) {
      if (attempt === 3) throw err;
      await sleep(3000 * attempt);
    }
  }
}

export async function getMe(token = config.tgToken) {
  return call('getMe', {}, { token });
}

/** Чаты, которые недавно писали боту (для поиска chat id). */
export async function recentChats(token = config.tgToken) {
  const updates = await call('getUpdates', { timeout: 0, allowed_updates: ['message'] }, { token });
  const chats = new Map();
  for (const u of updates) {
    const chat = u.message?.chat;
    if (chat) chats.set(String(chat.id), chat.username ? `@${chat.username}` : chat.first_name || chat.title || '');
  }
  return chats;
}

/**
 * Слушает команды. handlers: { check(), status() } — возвращают HTML-текст ответа.
 * Команды /check и /status принимаются только из вашего чата (TELEGRAM_CHAT_ID).
 */
export function startCommandLoop(handlers) {
  if (!config.tgToken) return;
  let offset = 0;

  const reply = (chatId, html) => sendMessage(html, chatId).catch((err) => log.warn('Telegram:', err.message));

  const handle = async (msg) => {
    const chatId = String(msg.chat.id);
    const command = String(msg.text || '').trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    if (!command.startsWith('/')) return;

    if (command === '/start' || command === '/id') {
      const own = chatId === config.tgChatId;
      await reply(
        chatId,
        own
          ? '👋 Бот работает. Команды:\n/check — проверить новые матчи сейчас\n/status — состояние бота'
          : `Ваш chat id: <code>${escapeHtml(chatId)}</code>\nВставьте его в .env в строку TELEGRAM_CHAT_ID и перезапустите бота.`,
      );
      return;
    }
    if (chatId !== config.tgChatId) return; // чужим не отвечаем

    if (command === '/check') {
      await reply(chatId, '🔎 Проверяю новые матчи…');
      await reply(chatId, await handlers.check());
    } else if (command === '/status') {
      await reply(chatId, await handlers.status());
    } else {
      await reply(chatId, 'Команды: /check — проверить сейчас, /status — состояние.');
    }
  };

  (async () => {
    // Пропускаем старые сообщения, накопившиеся пока бот был выключен.
    try {
      const old = await call('getUpdates', { offset: -1, timeout: 0 });
      if (old.length) offset = old.at(-1).update_id + 1;
    } catch (err) {
      log.warn('Telegram:', err.message);
    }
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const updates = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, { timeoutMs: 65_000 });
        for (const u of updates) {
          offset = u.update_id + 1;
          if (u.message?.text) {
            // eslint-disable-next-line no-await-in-loop
            await handle(u.message).catch((err) => log.error('Команда Telegram:', err.message));
          }
        }
      } catch (err) {
        log.warn('Telegram (команды):', err.message);
        // eslint-disable-next-line no-await-in-loop
        await sleep(10_000);
      }
    }
  })();
}
