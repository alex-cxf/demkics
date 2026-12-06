// В какие дни бот проверяет новые матчи.
import { parseDays } from './config.js';

const SHORT = { Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat' };
const RU = { mon: 'пн', tue: 'вт', wed: 'ср', thu: 'чт', fri: 'пт', sat: 'сб', sun: 'вс' };

export function weekdayIn(date, timeZone) {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone }).format(date);
  return SHORT[name];
}

export function isCheckDay(date, days, timeZone) {
  return days.has(weekdayIn(date, timeZone));
}

/** "fri,sat,sun" → "пт, сб, вс"; все дни → "каждый день". */
export function describeDays(raw) {
  const days = parseDays(raw);
  if (days.size === 7) return 'каждый день';
  return Object.keys(RU).filter((d) => days.has(d)).map((d) => RU[d]).join(', ');
}
