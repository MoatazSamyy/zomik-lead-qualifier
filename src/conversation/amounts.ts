import { toAsciiDigits } from "@/domain/phone";

/**
 * Reads money amounts that people type in digits: "٥ مليون", "3.5 million",
 * "٧٥٠ ألف", "٦٬٥٠٠٬٠٠٠", "من ٥ ل ٧ مليون".
 *
 * The model picks out the buyer's budget and quotes the words it came from.
 * When those words state one amount in digits, the arithmetic is done here,
 * so a slipped zero in the model's figure cannot reach the score or the
 * sheet. When the words are anything less than clear (an amount spelled out
 * in words, two unrelated figures, a down payment), this code stays out of
 * it and the model's figure stands.
 */

/** Digits to 0-9, lower case, one spelling of alef, no tatweel or vowel marks. */
export function normalizeForReading(text: string): string {
  return toAsciiDigits(text)
    .replace(/[\u0640\u064b-\u0652]/g, "") // tatweel and vowel marks
    .replace(/[أإآ]/g, "ا")
    .replace(/\u066b/g, ".") // Arabic decimal separator
    .replace(/[\u066c\u060c]/g, ",") // Arabic thousands separator and comma
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

// 6,500,000 | 6.500.000 | 6500000, 3.5, 3,5
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3}){2,}|\d+(?:[.,]\d+)?`;
const END = String.raw`(?![\p{L}])`;
const BILLION = String.raw`(?:مليار|billions?|bn)${END}`;
// A lone "m" is a million unless it is metres: "150 m2", "150 m²", "150 meters".
const MILLION = String.raw`(?:مليون|ملايين|millions?|mil|mln|mn)${END}|m(?![\p{L}\d²])`;
const THOUSAND = String.raw`(?:الف|الاف|thousand)${END}|k(?![\p{L}\d])`;
const FRACTION = String.raw`نصف|نص|ربع`;

/**
 * A number, with an optional "and a half" and an optional unit either side
 * of it. A digit glued to a Latin letter is not a number: Arabic typed in
 * Latin letters uses digits as letters ("3ayez sha2a").
 */
const TOKEN = new RegExp(
  String.raw`(?<![a-z\d.,])(?<num>${NUMBER})` +
    String.raw`(?:\s*(?:و\s*(?<fa>${FRACTION})${END}|and\s+a\s+(?<fe>half|quarter)${END}))?` +
    String.raw`\s*(?:(?<bn>${BILLION})|(?<mn>${MILLION})|(?<th>${THOUSAND}))?` +
    String.raw`(?:\s*و\s*(?<fb>${FRACTION})${END})?`,
  "gu",
);

/** A unit or fraction word standing on its own: the number was spelled out. */
const SPELLED_OUT =
  /مليون|ملايين|مليار|(?<![\p{L}])(?:الف|الاف|الفين)(?![\p{L}])|million|billion|thousand|(?<![\p{L}])half(?![\p{L}])|(?<![\p{L}])(?:نص|نصف|ربع)(?![\p{L}])/u;

/** Words that mean the figure is part of the price, not the whole budget. */
const PART_PAYMENT = /مقدم|داون|قسط|اقساط|down ?payment|instal|deposit/u;

const JOINS_A_RANGE = /^(?:-|–|—|~|to|or|and|:|ل|لـ|الى|الي|لحد|لغايه|لغاية|و|او|ولا)?$/u;
const JOINS_ONE_AMOUNT = /^(?:و|and|,)?$/u;

const FRACTIONS: Record<string, number> = {
  نص: 0.5,
  نصف: 0.5,
  ربع: 0.25,
  half: 0.5,
  quarter: 0.25,
};

interface Token {
  /** The number as typed, "and a half" included, before any unit. */
  number: number;
  /** 1,000, 1,000,000, 1,000,000,000, or null when no unit was typed. */
  unit: number | null;
  /** "and a half" after the unit: half of that unit. */
  extra: number;
  start: number;
  end: number;
}

const amount = (token: Token, unit = token.unit ?? 1) =>
  Math.round(token.number * unit + token.extra);

function parseNumber(text: string): number {
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) return Number(text.replaceAll(",", ""));
  if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(text)) return Number(text.replaceAll(".", ""));
  return Number(text.replace(",", "."));
}

function tokens(text: string): Token[] {
  const found: Token[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const groups = match.groups ?? {};
    const unitText = groups.bn ?? groups.mn ?? groups.th;
    const afterNumber = match.index + groups.num.length;
    const unitAttached = unitText !== undefined && text.startsWith(unitText, afterNumber);
    if (/[a-z]/.test(text[afterNumber] ?? "") && !unitAttached) continue; // "3ayez"

    let number = parseNumber(groups.num) + (FRACTIONS[groups.fa ?? groups.fe ?? ""] ?? 0);
    let unit: number | null = groups.bn ? 1e9 : groups.mn ? 1e6 : groups.th ? 1e3 : null;
    // "m" and "k" are shorthand for small numbers only: "5m", "800k", not "6500000 m".
    if ((groups.mn === "m" || groups.th === "k") && number >= 1000) unit = null;
    const fractionAfter = FRACTIONS[groups.fb ?? ""] ?? 0;
    const extra = unit === null ? 0 : fractionAfter * unit;
    if (unit === null) number += fractionAfter;

    found.push({ number, unit, extra, start: match.index, end: match.index + match[0].length });
  }
  return found;
}

export type AmountReading =
  /** One amount, unit and all: "5 مليون", "3 مليون و 500 الف", "800k". */
  | { kind: "amount"; value: number }
  /** A range with a unit; value is its upper end: "من 5 ل 7 مليون". */
  | { kind: "range"; value: number }
  /** A number with no unit ("5", "6500000"): its size is for the caller to judge. */
  | { kind: "bare"; number: number }
  /** There are figures, but this code will not vouch for a reading. */
  | { kind: "unclear" }
  /** No figures. */
  | { kind: "none" };

export function readAmount(raw: string): AmountReading {
  const text = normalizeForReading(raw);
  const found = tokens(text);

  let rest = text;
  for (const token of [...found].reverse()) {
    rest = rest.slice(0, token.start) + " ".repeat(token.end - token.start) + rest.slice(token.end);
  }
  const spelledOut = SPELLED_OUT.test(rest);

  if (found.length === 0) return spelledOut ? { kind: "unclear" } : { kind: "none" };
  if (spelledOut || PART_PAYMENT.test(text) || found.length > 2) return { kind: "unclear" };

  if (found.length === 1) {
    const [only] = found;
    return only.unit === null
      ? { kind: "bare", number: only.number }
      : { kind: "amount", value: amount(only) };
  }

  const [first, second] = found;
  const between = text.slice(first.end, second.start).trim();

  // "3 مليون و 500 الف": a smaller unit completing a larger one.
  if (
    first.unit !== null &&
    second.unit !== null &&
    second.unit < first.unit &&
    amount(second) < first.unit &&
    JOINS_ONE_AMOUNT.test(between)
  ) {
    return { kind: "amount", value: amount(first) + amount(second) };
  }

  if (!JOINS_A_RANGE.test(between)) return { kind: "unclear" };

  // "5 ل 7 مليون": the unit after the second number covers the first.
  if (second.unit !== null) {
    const low = amount(first, first.unit ?? second.unit);
    const high = amount(second);
    return low < high ? { kind: "range", value: high } : { kind: "unclear" };
  }
  if (first.unit === null) {
    return first.number < second.number
      ? { kind: "bare", number: second.number }
      : { kind: "unclear" };
  }
  return { kind: "unclear" };
}

export interface PlausibleRange {
  min: number;
  max: number;
}

export interface BudgetCheck {
  /** The budget to record, or null when none can be trusted. */
  value: number | null;
  /** What was changed and why, when anything was. Holds figures only. */
  note: string | null;
}

const plain = (value: number) => Math.round(value).toLocaleString("en-US");

/**
 * Settles the budget from the model's figure and the buyer's own words.
 *
 * - Words that state one amount with its unit: that amount.
 * - A range: its upper end, the most the buyer says they can pay.
 * - A number with no unit ("ميزانيتي 5", "6,500,000"): it may be in units,
 *   thousands or millions. The model's figure stands if it is one of those
 *   and plausible; otherwise, if only one of them is plausible, that one.
 * - Anything else: the model's figure.
 * A figure outside the plausible range is dropped, never guessed at.
 */
export function checkBudget(
  modelValue: number | null,
  quote: string | null,
  range: PlausibleRange,
): BudgetCheck {
  if (modelValue === null || !Number.isFinite(modelValue)) return { value: null, note: null };
  const given = Math.round(modelValue);
  const plausible = (value: number) => value >= range.min && value <= range.max;

  let value = given;
  const reading: AmountReading = quote ? readAmount(quote) : { kind: "none" };
  if (reading.kind === "amount" || reading.kind === "range") {
    value = reading.value;
  } else if (reading.kind === "bare") {
    const candidates = [1, 1e3, 1e6]
      .map((unit) => Math.round(reading.number * unit))
      .filter(plausible);
    if (!candidates.includes(given) && candidates.length === 1) value = candidates[0];
  }

  if (!plausible(value)) {
    return { value: null, note: `Budget ${plain(value)} is not a plausible amount; left blank` };
  }
  return {
    value,
    note:
      value === given
        ? null
        : `Budget read from the buyer's own words as ${plain(value)}; the model gave ${plain(given)}`,
  };
}
