import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Bir koşul gerçekleşene kadar bekler (her 10 ms'de bir bakar).
 * Postacı arka planda kendi zamanlamasıyla çalışıyor; "şu kadar bekle" demek yerine
 * "şu olana kadar bekle" diyoruz. Böylece test hem hızlı hem kararlı olur.
 */
export async function waitFor(condition, { timeoutMs = 3000, what = 'koşul' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`${what}: ${timeoutMs} ms içinde gerçekleşmedi`);
    }
    await sleep(10);
  }
}
