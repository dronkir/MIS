/** «1.10.0» новее «1.9.3». Непонятную версию с сервера не считаем поводом закрыть приложение. */
export function isOlder(current: string, min: string | undefined): boolean {
  if (!min || !/^\d+(\.\d+)*$/.test(min)) return false;
  const [a, b] = [current, min].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}
