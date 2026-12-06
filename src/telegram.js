// Telegram Bot API: отправка, удаление сообщений и приём входящих.
import { config } from './config.js';
import { log } from './log.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function call(method, payload, { timeoutMs = 30_000 } = {}) {
  const res = await fetch(`https://api.telegram.org/bot${config.tgToken}/${method}`, {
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
    if (body.error_code === 409) throw new Error('Этот бот уже запущен в другом месте (две копии одновременно).');
    throw new Error(`Telegram: ${body.description}`);
  }
  return body.result;
}

export async function sendMessage(html, chatId) {
  if (!chatId) {
    log.warn('Некому отправить сообщение (бот ещё не привязан к чату):', html.replace(/<[^>]+>/g, ''));
    return null;
  }
  const text = html.length > 4000 ? `${html.slice(0, 3990)}…` : html;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    } catch (err) {
      if (attempt >= 3) throw err;
      await sleep(3000 * attempt);
    }
  }
}

/** Удаляет сообщение (например, с паролем). Ошибки не критичны. */
export async function deleteMessage(chatId, messageId) {
  try {
    await call('deleteMessage', { chat_id: chatId, message_id: messageId });
    return true;
  } catch (err) {
    log.warn('Не удалось удалить сообщение:', err.message);
    return false;
  }
}

export async function getMe() {
  return call('getMe', {});
}

/** Принимает входящие сообщения и передаёт их в onMessage(message). Работает бесконечно. */
export function startPolling(onMessage) {
  let offset = 0;
  (async () => {
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const updates = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, { timeoutMs: 65_000 });
        for (const u of updates) {
          offset = u.update_id + 1;
          const msg = u.message;
          // Старые сообщения (пока бот был выключен) пропускаем, чтобы не выполнять устаревшие команды.
          if (!msg?.text || msg.date * 1000 < Date.now() - 15 * 60_000) continue;
          // По одному и по порядку; долгие шаги мастер запускает в фоне сам.
          // eslint-disable-next-line no-await-in-loop
          await Promise.resolve(onMessage(msg)).catch((err) => log.error('Обработка сообщения:', err.message));
        }
      } catch (err) {
        log.warn('Telegram:', err.message);
        // eslint-disable-next-line no-await-in-loop
        await sleep(10_000);
      }
    }
  })();
}
