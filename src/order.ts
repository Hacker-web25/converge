/**
 * Plain code-unit order for strings. It does not depend on the locale, so the
 * same strings sort the same way on every device.
 */
export function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
