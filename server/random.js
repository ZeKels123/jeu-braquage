import { randomInt, randomBytes } from 'node:crypto';

export const rand = (n) => randomInt(n);
export const pick = (list) => list[randomInt(list.length)];
export const token = () => randomBytes(18).toString('base64url');

export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
