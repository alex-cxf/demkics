#!/usr/bin/env bash
# Установка или обновление бота демок CS2 на сервере с Ubuntu/Debian.
#
#   curl -fsSL https://raw.githubusercontent.com/alex-cxf/demkics/main/install.sh | sudo bash
#
# Повторный запуск обновляет бота до свежей версии; настройки (.env и data/) сохраняются.
# Для закрытого репозитория передайте токен GitHub: GITHUB_TOKEN=... bash install.sh
set -euo pipefail

REPO="${REPO:-alex-cxf/demkics}"
BRANCH="${BRANCH:-main}"
DIR="${DIR:-/opt/demkics}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Запустите от root (через sudo)."

if ! command -v docker >/dev/null 2>&1; then
  say "Устанавливаю Docker (1–2 минуты)…"
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || die "Не найден docker compose. Установите Docker заново: curl -fsSL https://get.docker.com | sh"

say "Скачиваю бота из github.com/$REPO…"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
auth=()
if [ -n "${GITHUB_TOKEN:-}" ]; then auth=(-H "Authorization: Bearer $GITHUB_TOKEN"); fi
curl -fsSL "${auth[@]}" "https://api.github.com/repos/$REPO/tarball/$BRANCH" -o "$tmp/bot.tar.gz" \
  || die "Не удалось скачать бота. Если репозиторий закрытый — запустите с GITHUB_TOKEN=…"
mkdir -p "$tmp/src" "$DIR"
tar -xzf "$tmp/bot.tar.gz" -C "$tmp/src" --strip-components=1
rm -rf "$DIR/src" "$DIR/test"
cp -a "$tmp/src/." "$DIR/"
cd "$DIR"

[ -f .env ] || cp .env.example .env
chmod 600 .env
token="$(grep -E '^TELEGRAM_BOT_TOKEN=' .env | head -n1 | cut -d= -f2- | tr -d "\"' ")"
[ -n "$token" ] || token="${TELEGRAM_BOT_TOKEN:-}"
while ! [[ "$token" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]]; do
  [ -n "$token" ] && echo "Токен выглядит неправильно. Пример: 123456789:AAE…"
  printf 'Вставьте токен Telegram-бота от @BotFather и нажмите Enter: '
  read -r token </dev/tty || die "Не удалось прочитать токен. Передайте его так: TELEGRAM_BOT_TOKEN=… bash install.sh"
  token="$(printf '%s' "$token" | tr -d "\"' ")"
done
if grep -qE '^TELEGRAM_BOT_TOKEN=' .env; then
  sed -i "s|^TELEGRAM_BOT_TOKEN=.*|TELEGRAM_BOT_TOKEN=$token|" .env
else
  printf '\nTELEGRAM_BOT_TOKEN=%s\n' "$token" >> .env
fi

say "Собираю и запускаю бота (2–3 минуты)…"
docker compose up -d --build

username="$(curl -fsS "https://api.telegram.org/bot$token/getMe" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p' || true)"
sleep 3
docker compose ps --format '{{.Name}}: {{.Status}}' 2>/dev/null || true

say "✅ Готово!"
if [ -n "$username" ]; then
  echo "Откройте https://t.me/$username и нажмите «Старт» — бот сам задаст все вопросы."
else
  echo "Откройте своего бота в Telegram и нажмите «Старт» — он сам задаст все вопросы."
fi
echo "Логи бота: cd $DIR && docker compose logs -f"
