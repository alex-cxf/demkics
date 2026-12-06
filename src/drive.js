// Загрузка на Google Диск через rclone (настраивается один раз: rclone config).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';

const exec = promisify(execFile);

async function rclone(args, timeoutMs = 60 * 60 * 1000) {
  try {
    const { stdout } = await exec('rclone', args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 });
    return stdout.trim();
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('Программа rclone не найдена. Запускайте бота через Docker.');
    const details = String(err.stderr || err.message).trim().split('\n').slice(-3).join(' ');
    if (/didn't find section in config file|config file .* not found|NOTICE: Config file .* not found/i.test(details)) {
      throw new Error(`Google Диск не подключён: в rclone нет подключения «${config.rcloneRemote}». Выполните: docker compose run --rm bot rclone config`);
    }
    if (/invalid_grant|token expired|oauth2: cannot fetch token/i.test(details)) {
      throw new Error('Доступ rclone к Google Диску истёк или отозван. Переподключите: docker compose run --rm bot rclone config reconnect gdrive:');
    }
    throw new Error(`rclone: ${details}`);
  }
}

function remotePath(fileName) {
  const folder = config.driveFolder.replace(/^\/+|\/+$/g, '');
  return `${config.rcloneRemote}:${folder ? `${folder}/` : ''}${fileName}`;
}

/** Загружает файл и возвращает ссылку на него. */
export async function uploadToDrive(localPath, fileName) {
  const target = remotePath(fileName);
  await rclone(['copyto', localPath, target, '--retries', '5', '--low-level-retries', '20', '--drive-chunk-size', '64M']);

  if (config.driveLinkMode === 'public') {
    // Ссылка «для всех, у кого есть ссылка».
    return rclone(['link', target], 2 * 60 * 1000);
  }
  // Личная ссылка: откроется только в вашем аккаунте Google.
  const stat = JSON.parse(await rclone(['lsjson', '--stat', target], 2 * 60 * 1000));
  if (!stat?.ID) return null;
  return `https://drive.google.com/file/d/${stat.ID}/view`;
}

/** Проверка, что Google Диск подключён: создаёт папку (если её нет) и пробует узнать свободное место. */
export async function checkDrive() {
  const folder = config.driveFolder.replace(/^\/+|\/+$/g, '');
  await rclone(['mkdir', `${config.rcloneRemote}:${folder}`], 60 * 1000);
  try {
    const about = JSON.parse(await rclone(['about', `${config.rcloneRemote}:`, '--json'], 60 * 1000));
    return { free: about.free ?? null, total: about.total ?? null };
  } catch {
    return { free: null, total: null };
  }
}
