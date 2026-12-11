export const today = () => new Date().toISOString().slice(0, 10);

export function lastDays(n: number) {
  const base = Date.parse(today());
  return Array.from({ length: n }, (_, i) => new Date(base - (n - 1 - i) * 86400000).toISOString().slice(0, 10));
}
