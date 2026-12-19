/**
 * Dates as Google Sheets stores them.
 *
 * Columns B (Date received) and S (Last contact) hold real dates: a number
 * counting days since 30 December 1899, shown as yyyy-mm-dd by the cell's
 * format. Writing that number keeps the Dashboard's date formulas working;
 * writing the text "2026-12-19" would not.
 */

const DAY_MS = 86_400_000;
/** 1 January 1970 as a sheet serial number. */
const UNIX_EPOCH_SERIAL = 25_569;

/** "2026-12-19" to 46375. Null when the text is not a real calendar date. */
export function isoDateToSerial(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day
  ) {
    return null; // 2026-02-30 and friends
  }
  return ms / DAY_MS + UNIX_EPOCH_SERIAL;
}

/** 46375 to "2026-12-19". Any time of day in the serial is dropped. */
export function serialToIsoDate(serial: number): string {
  const ms = (Math.floor(serial) - UNIX_EPOCH_SERIAL) * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

const CAIRO_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Cairo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The calendar date in Cairo at this instant, as YYYY-MM-DD. */
export function cairoDate(instant: Date): string {
  return CAIRO_DATE.format(instant);
}
