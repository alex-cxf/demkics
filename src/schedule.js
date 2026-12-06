// В какие дни бот проверяет новые матчи.
const SHORT = { Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat' };

export function weekdayIn(date, timeZone) {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone }).format(date);
  return SHORT[name];
}

export function isCheckDay(date, days, timeZone) {
  return days.has(weekdayIn(date, timeZone));
}
