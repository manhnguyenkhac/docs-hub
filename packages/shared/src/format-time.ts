/** Vietnam, as everywhere in the project: a time means the same on every device the owner uses. */
const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

/** A time (ISO 8601 text or epoch milliseconds) as `dd/MM/yyyy HH:mm` in Vietnam, not in the device's time zone. */
export function formatDateTime(time: string | number): string {
  const at = new Date(time)
  if (Number.isNaN(at.getTime())) return String(time)
  // British English has this order and 24 hours; it only adds a comma between the two.
  return formatter.format(at).replace(',', '')
}
