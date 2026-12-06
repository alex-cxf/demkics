// Простой лог с временем: docker compose logs -f покажет его.
import { config } from './config.js';

function stamp() {
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: config.timeZone,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date());
  } catch {
    return new Date().toISOString();
  }
}

export const log = {
  info: (...args) => console.log(`[${stamp()}]`, ...args),
  warn: (...args) => console.warn(`[${stamp()}] ⚠️`, ...args),
  error: (...args) => console.error(`[${stamp()}] ❌`, ...args),
};
