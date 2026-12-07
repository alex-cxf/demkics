#!/usr/bin/env bash
# Установка или обновление бота демок CS2 на сервере с Ubuntu/Debian.
#
#   curl -fsSL https://raw.githubusercontent.com/alex-cxf/demkics/main/install.sh | sudo bash
#
# Повторный запуск обновляет бота до свежей версии; настройки (.env и data/) сохраняются.
# Для закрытого репозитория передайте токен GitHub: GITHUB_TOKEN=... bash install.sh
set -Eeuo pipefail

REPO="${REPO:-alex-cxf/demkics}"
BRANCH="${BRANCH:-main}"
DIR="${DIR:-/opt/demkics}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
trap 'printf "\n\033[31mУстановка прервалась на строке %s. Пришлите этот текст — разберёмся.\033[0m\n" "$LINENO" >&2' ERR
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
# Значение из .env (пусто, если строки нет — старые .env могут не содержать новых ключей).
get_env() { { grep -E "^$1=" .env || true; } | head -n1 | cut -d= -f2- | tr -d "\"' "; }
token="$(get_env TELEGRAM_BOT_TOKEN)"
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

# Ключи my.telegram.org: с ними бот присылает демки файлом (до 2 ГБ), без них — только ссылкой.
set_env() {
  if grep -qE "^$1=" .env 2>/dev/null; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
api_id="$(get_env TELEGRAM_API_ID)"
api_hash="$(get_env TELEGRAM_API_HASH)"
[ -n "$api_id" ] || api_id="${TELEGRAM_API_ID:-}"
[ -n "$api_hash" ] || api_hash="${TELEGRAM_API_HASH:-}"
if ! [[ "$api_id" =~ ^[0-9]{3,12}$ && "$api_hash" =~ ^[a-fA-F0-9]{32}$ ]]; then
  say "Нужны ключи Telegram, чтобы бот мог присылать демки файлом (до 2 ГБ)."
  echo "Откройте https://my.telegram.org → войдите по номеру телефона → API development tools."
  echo "Заполните App title и Short name любыми словами (например cs2demos) и нажмите Create application."
  while ! [[ "$api_id" =~ ^[0-9]{3,12}$ ]]; do
    printf 'Вставьте App api_id (число) и нажмите Enter: '
    read -r api_id </dev/tty || die "Не удалось прочитать api_id."
    api_id="$(printf '%s' "$api_id" | tr -d "\"' ")"
  done
  while ! [[ "$api_hash" =~ ^[a-fA-F0-9]{32}$ ]]; do
    printf 'Вставьте App api_hash (32 символа) и нажмите Enter: '
    read -r api_hash </dev/tty || die "Не удалось прочитать api_hash."
    api_hash="$(printf '%s' "$api_hash" | tr -d "\"' ")"
  done
fi
set_env TELEGRAM_API_ID "$api_id"
set_env TELEGRAM_API_HASH "$api_hash"
mkdir -p data/tmp

# Имя бота узнаём до запуска: после перехода на свой сервер Bot API облачный адрес на время недоступен.
username="$(curl -fsS "https://api.telegram.org/bot$token/getMe" 2>/dev/null | sed -n 's/.*"username":"\([^"]*\)".*/\1/p' || true)"

say "Собираю и запускаю бота (2–3 минуты)…"
docker compose up -d --build

sleep 3
docker compose ps --format '{{.Name}}: {{.Status}}' 2>/dev/null || true

say "✅ Готово!"
if [ -f data/state.json ]; then
  echo "Бот обновлён, настройки сохранены. В Telegram придёт «🟢 Бот демок CS2 запущен»."
elif [ -n "$username" ]; then
  echo "Откройте https://t.me/$username и нажмите «Старт» — бот сам задаст все вопросы."
else
  echo "Откройте своего бота в Telegram и нажмите «Старт» — он сам задаст все вопросы."
fi
echo "Логи бота: cd $DIR && docker compose logs -f"
