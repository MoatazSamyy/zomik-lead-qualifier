/**
 * Egyptian mobile numbers.
 *
 * National form: 01X XXXX XXXX (11 digits, X after "01" is 0, 1, 2 or 5).
 * E.164 form: +201XXXXXXXXX. The sheet shows the national form; the database
 * keeps E.164 and dedupes on it.
 */

const ARABIC_INDIC_ZERO = 0x0660; // ٠
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0; // ۰ (Persian and Urdu keyboards)

/** Replaces Arabic-Indic digits (٠-٩ and ۰-۹) with 0-9. Everything else is kept. */
export function toAsciiDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
    const code = digit.charCodeAt(0);
    const zero =
      code >= EXTENDED_ARABIC_INDIC_ZERO
        ? EXTENDED_ARABIC_INDIC_ZERO
        : ARABIC_INDIC_ZERO;
    return String(code - zero);
  });
}

export interface EgyptianMobile {
  /** +201001234567 */
  e164: string;
  /** 01001234567 */
  national: string;
}

const NATIONAL_MOBILE = /^01[0125]\d{8}$/;

/**
 * Reads a phone number however it was typed: spaces, dashes, brackets, +20,
 * 0020, Arabic digits, or a spreadsheet number that lost its leading zero.
 * Returns null when it is not an Egyptian mobile.
 */
export function parseEgyptianMobile(
  raw: string | number | null | undefined,
): EgyptianMobile | null {
  if (raw === null || raw === undefined) return null;
  let digits = toAsciiDigits(String(raw)).replace(/\D/g, "");

  if (digits.startsWith("0020")) digits = digits.slice(2);
  if (digits.startsWith("20") && digits.length === 12) {
    digits = `0${digits.slice(2)}`; // +20 100 123 4567
  } else if (digits.startsWith("200") && digits.length === 13) {
    digits = digits.slice(2); // +20 0100 123 4567
  } else if (digits.length === 10 && digits.startsWith("1")) {
    digits = `0${digits}`; // 1001234567: a number cell dropped the zero
  }

  if (!NATIONAL_MOBILE.test(digits)) return null;
  return { e164: `+20${digits.slice(1)}`, national: digits };
}

/** Last four digits only, for logs. Never log a full number at info level. */
export function maskPhone(raw: string | null | undefined): string {
  const digits = toAsciiDigits(raw ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `***${digits.slice(-4)}` : "***";
}
