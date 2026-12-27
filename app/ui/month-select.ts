/** Keep `target` if it is in the list; otherwise the newest month, then `fallbackYm`. */
export function resolveSelectedMonth(
  months: ReadonlyArray<{ ym: string }>,
  target: string,
  fallbackYm: string
): string {
  if (months.some((row) => row.ym === target)) return target;
  return months.at(-1)?.ym ?? fallbackYm;
}
