import { describe, expect, it } from "vitest";
import { type AmountReading, checkBudget, normalizeForReading, readAmount } from "./amounts";
import { EXTRACTION } from "./config";

const BUY = EXTRACTION.plausibleBudget.buy;
const RENT = EXTRACTION.plausibleBudget.rent;

const amount = (value: number): AmountReading => ({ kind: "amount", value });
const range = (value: number): AmountReading => ({ kind: "range", value });
const bare = (number: number): AmountReading => ({ kind: "bare", number });
const unclear: AmountReading = { kind: "unclear" };
const none: AmountReading = { kind: "none" };

describe("readAmount", () => {
  it.each<[string, AmountReading]>([
    // Arabic numerals with a unit
    ["٥ مليون", amount(5_000_000)],
    ["ميزانيتي ٥ مليون جنيه", amount(5_000_000)],
    ["٣.٥ مليون", amount(3_500_000)],
    ["٣٫٥ مليون", amount(3_500_000)], // Arabic decimal separator
    ["٣,٥ مليون", amount(3_500_000)], // comma as the decimal mark
    ["٧ ملايين", amount(7_000_000)],
    ["٧٥٠ ألف", amount(750_000)],
    ["٨٠٠ الف جنيه", amount(800_000)],
    ["٢٥ ألف في الشهر", amount(25_000)],
    ["١٠ آلاف", amount(10_000)],
    ["١.٢ مليار", amount(1_200_000_000)],
    ["ب٦ مليون", amount(6_000_000)], // preposition glued to the number
    ["مش اكتر من ٤ مليون", amount(4_000_000)],
    // "and a half", "and a quarter"
    ["٣ ونص مليون", amount(3_500_000)],
    ["٣ مليون ونص", amount(3_500_000)],
    ["٢ مليون وربع", amount(2_250_000)],
    ["١١ مليون ونصف", amount(11_500_000)],
    // millions and thousands together
    ["٣ مليون و ٥٠٠ ألف", amount(3_500_000)],
    ["2 مليون و300 الف", amount(2_300_000)],
    // English and shorthand
    ["5m", amount(5_000_000)],
    ["5.5M EGP", amount(5_500_000)],
    ["around 7 million", amount(7_000_000)],
    ["3 and a half million", amount(3_500_000)],
    ["4 mil", amount(4_000_000)],
    ["800k", amount(800_000)],
    ["35K per month", amount(35_000)],
    ["3ayez sha2a b 5 million", amount(5_000_000)], // digits used as letters are not numbers
  ])("reads %s as one amount", (text, expected) => {
    expect(readAmount(text)).toEqual(expected);
  });

  it.each<[string, AmountReading]>([
    ["من ٥ ل ٧ مليون", range(7_000_000)],
    ["٥-٧ مليون", range(7_000_000)],
    ["5 to 7 million", range(7_000_000)],
    ["بين ٤ و ٦ مليون", range(6_000_000)],
    ["٨٠٠ ألف - ١ مليون", range(1_000_000)],
    ["٣٠ او ٣٥ الف", range(35_000)],
    ["٥ مليون لحد ٦ مليون", range(6_000_000)],
  ])("reads %s as a range and takes its upper end", (text, expected) => {
    expect(readAmount(text)).toEqual(expected);
  });

  it.each<[string, AmountReading]>([
    ["٦٬٥٠٠٬٠٠٠", bare(6_500_000)], // Arabic thousands separator
    ["6,500,000 جنيه", bare(6_500_000)],
    ["6.500.000", bare(6_500_000)],
    ["٥٠٠٠٠٠٠", bare(5_000_000)],
    ["ميزانيتي ٥", bare(5)],
    ["30000", bare(30_000)],
    ["من ٥ ل ٧", bare(7)],
    ["5000 m", bare(5000)], // not five thousand million
  ])("reads %s as a number with no unit", (text, expected) => {
    expect(readAmount(text)).toEqual(expected);
  });

  it.each([
    "خمسة مليون", // spelled out
    "مليون ونص",
    "نص مليون",
    "مليونين",
    "half a million",
    "٥ مليون او ستة مليون",
    "مقدم ٥٠٠ ألف", // a down payment is not the budget
    "قسط ٢٠ ألف في الشهر",
    "500k down payment",
    "شقة ٣ غرف ب ٥ مليون", // two unrelated figures
    "١٥٠ متر ب ٥ مليون",
    "٥ مليون او ٦",
    "٧ ل ٥ مليون", // not ascending
    "٥ و ٦ و ٧ مليون",
  ])("will not vouch for %s", (text) => {
    expect(readAmount(text)).toEqual(unclear);
  });

  it.each(["مش عايز اقول", "لسه مش محدد", "", "3ayez sha2a", "depends on the price"])(
    "finds no figures in %j",
    (text) => {
      expect(readAmount(text)).toEqual(none);
    },
  );

  it("does not read metres as millions", () => {
    expect(readAmount("150 m2")).toEqual(bare(150));
    expect(readAmount("150 m²")).toEqual(bare(150));
    expect(readAmount("150 meters")).toEqual(bare(150));
  });
});

describe("normalizeForReading", () => {
  it("turns Arabic and Persian digits into 0-9", () => {
    expect(normalizeForReading("٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789 0123456789");
  });

  it("gives alef one spelling and drops vowel marks and stretching", () => {
    expect(normalizeForReading("أَلْف")).toBe("الف");
    expect(normalizeForReading("آلاف")).toBe("الاف");
    expect(normalizeForReading("مليـــون")).toBe("مليون");
  });
});

describe("checkBudget", () => {
  it.each<[string, number | null, string | null, number | null]>([
    ["the right figure is kept", 5_000_000, "٥ مليون", 5_000_000],
    ["a dropped zero is put back", 500_000, "٥ مليون", 5_000_000],
    ["an extra zero is taken off", 50_000_000, "٥ مليون", 5_000_000],
    ["thousands taken for millions", 750_000_000, "٧٥٠ ألف", 750_000],
    ["and a half", 3_000_000, "٣ ونص مليون", 3_500_000],
    ["a range gives its upper end", 5_000_000, "من ٥ ل ٧ مليون", 7_000_000],
    ["a lone number left as typed becomes millions", 5, "ميزانيتي ٥", 5_000_000],
    ["a lone number already in millions is kept", 5_000_000, "٥", 5_000_000],
    ["a lone number with the wrong size is corrected", 50_000_000, "٥", 5_000_000],
    ["an amount typed in full wins over a slip", 650_000, "٦٬٥٠٠٬٠٠٠", 6_500_000],
    ["a lone number with two fair readings: the model's stands", 150_000, "150", 150_000],
    ["a lone number with two fair readings: the model's stands", 150_000_000, "150", 150_000_000],
    ["spelled out: the model's figure stands", 5_000_000, "خمسة مليون", 5_000_000],
    ["a total beside a down payment: the model's figure stands", 8_000_000, "مقدم ٢ مليون والاجمالي ٨ مليون", 8_000_000],
    ["no quote: the model's figure stands", 5_000_000, null, 5_000_000],
    ["a fraction of a pound is rounded", 5_000_000.4, null, 5_000_000],
    ["no budget", null, "٥ مليون", null],
    ["not a number", Number.NaN, "٥ مليون", null],
    ["too small to be a purchase budget", 5, null, null],
    ["too large to be a purchase budget", 5_000_000_000, "٥ مليار", null],
  ])("purchase: %s", (_name, given, quote, expected) => {
    expect(checkBudget(given, quote, BUY).value).toBe(expected);
  });

  it.each<[string, number | null, string | null, number | null]>([
    ["thousands a month", 25_000, "٢٥ ألف في الشهر", 25_000],
    ["a lone number becomes thousands", 30, "٣٠", 30_000],
    ["a lone number already in thousands is kept", 75_000, "٧٥", 75_000],
    ["a slipped zero", 6_000, "٦٠ ألف", 60_000],
    ["a purchase price is not a monthly rent", 5_000_000, "٥ مليون", null],
  ])("rent: %s", (_name, given, quote, expected) => {
    expect(checkBudget(given, quote, RENT).value).toBe(expected);
  });

  it("says what it changed, in figures only", () => {
    expect(checkBudget(500_000, "ميزانيتي ٥ مليون", BUY).note).toBe(
      "Budget read from the buyer's own words as 5,000,000; the model gave 500,000",
    );
    expect(checkBudget(5, null, BUY).note).toBe("Budget 5 is not a plausible amount; left blank");
    expect(checkBudget(5_000_000, "٥ مليون", BUY).note).toBeNull();
  });
});
