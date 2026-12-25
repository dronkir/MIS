import { randomBytes, randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

export const PASSWORD_MIN = 10;

/** argon2id — алгоритм библиотеки по умолчанию. */
export const hashPassword = (password: string) => hash(password);

let dummy: Promise<string> | undefined;
/** Для несуществующего логина считаем хэш-пустышку: по времени ответа нельзя понять, есть ли такой логин. */
export async function verifyPassword(stored: string | undefined, password: string): Promise<boolean> {
  dummy ??= hash(randomBytes(16).toString('hex'));
  const ok = await verify(stored ?? (await dummy), password);
  return stored !== undefined && ok;
}

/** Без похожих знаков (0/O, 1/l), чтобы пароль можно было продиктовать. */
export function temporaryPassword(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 12 }, () => abc[randomInt(abc.length)]).join('');
}

export function passwordProblem(next: string, login: string): string | null {
  if (next.length < PASSWORD_MIN) return `Пароль: не меньше ${PASSWORD_MIN} знаков.`;
  if (next.toLowerCase().includes(login.toLowerCase())) return 'Пароль не должен содержать логин.';
  if (new Set(next).size < 4) return 'Слишком простой пароль: используйте больше разных знаков.';
  return null;
}
