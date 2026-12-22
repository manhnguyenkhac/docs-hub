// Helpers for the values of the catalog; their Vietnamese labels are in @docs-hub/shared labels.ts.

/** Falls back to the raw value, so a value the SPA does not know yet (added to page.json or D1 later) still shows. */
export function label<T extends string>(labels: Record<T, string>, value: T): string {
  return (labels as Record<string, string>)[value] ?? value
}

/** `2026-11-30` → `30/11/2026`. */
export function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-')
  return year && month && day ? `${day}/${month}/${year}` : isoDate
}
