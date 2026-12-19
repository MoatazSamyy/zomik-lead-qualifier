import { describe, expect, it } from "vitest";
import { maskPhone, parseEgyptianMobile, toAsciiDigits } from "./phone";

describe("toAsciiDigits", () => {
  it("converts Arabic-Indic and Persian digits and keeps the rest", () => {
    expect(toAsciiDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(toAsciiDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(toAsciiDigits("٥ مليون")).toBe("5 مليون");
    expect(toAsciiDigits("plain 42")).toBe("plain 42");
  });
});

describe("parseEgyptianMobile", () => {
  const expected = { e164: "+201001234567", national: "01001234567" };

  it.each([
    ["national", "01001234567"],
    ["spaced like the sheet", "0100 123 4567"],
    ["dashes and brackets", "(010) 0123-4567"],
    ["plus country code", "+201001234567"],
    ["spaced country code", "+20 100 123 4567"],
    ["00 country code", "00201001234567"],
    ["country code without plus", "201001234567"],
    ["country code and a stray zero", "+20 0100 123 4567"],
    ["leading zero lost in a number cell", "1001234567"],
    ["Arabic digits", "٠١٠٠١٢٣٤٥٦٧"],
    ["Persian digits", "۰۱۰۰۱۲۳۴۵۶۷"],
  ])("reads %s", (_label, input) => {
    expect(parseEgyptianMobile(input)).toEqual(expected);
  });

  it("reads a number, as a spreadsheet returns it", () => {
    expect(parseEgyptianMobile(1001234567)).toEqual(expected);
  });

  it.each(["010", "011", "012", "015"])("accepts the %s prefix", (prefix) => {
    expect(parseEgyptianMobile(`${prefix}12345678`)?.national).toBe(
      `${prefix}12345678`,
    );
  });

  it.each([
    ["empty", ""],
    ["null", null],
    ["undefined", undefined],
    ["too short", "0100123456"],
    ["too long", "010012345678"],
    ["unknown mobile prefix", "01301234567"],
    ["Cairo landline", "0223456789"],
    ["another country", "+966501234567"],
    ["words", "call me"],
  ])("rejects %s", (_label, input) => {
    expect(parseEgyptianMobile(input)).toBeNull();
  });
});

describe("maskPhone", () => {
  it("keeps only the last four digits", () => {
    expect(maskPhone("0100 123 4567")).toBe("***4567");
    expect(maskPhone("12")).toBe("***");
    expect(maskPhone(null)).toBe("***");
  });
});
