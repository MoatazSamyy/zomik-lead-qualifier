import { describe, expect, it } from "vitest";
import { cairoDate, isoDateToSerial, serialToIsoDate } from "./dates";

describe("isoDateToSerial", () => {
  // The serial numbers are the ones the team's sheet holds for these dates.
  it.each([
    ["2026-11-19", 46345],
    ["2026-12-18", 46374],
    ["2026-12-19", 46375],
    ["1899-12-31", 1],
    ["2024-02-29", 45351],
  ])("turns %s into %i", (iso, serial) => {
    expect(isoDateToSerial(iso)).toBe(serial);
  });

  it.each(["", "19/12/2026", "2026-12-19T10:00:00Z", "2026-13-01", "2026-02-30", "2025-02-29"])(
    "rejects %j",
    (text) => {
      expect(isoDateToSerial(text)).toBeNull();
    },
  );
});

describe("serialToIsoDate", () => {
  it("is the reverse, and drops the time of day", () => {
    expect(serialToIsoDate(46375)).toBe("2026-12-19");
    expect(serialToIsoDate(46375.75)).toBe("2026-12-19");
    expect(serialToIsoDate(isoDateToSerial("2027-01-01") ?? 0)).toBe("2027-01-01");
  });
});

describe("cairoDate", () => {
  it("gives the calendar date in Cairo, not in UTC", () => {
    // 22:30 UTC is 00:30 the next day in Cairo in winter (UTC+2).
    expect(cairoDate(new Date("2026-12-19T22:30:00Z"))).toBe("2026-12-20");
    expect(cairoDate(new Date("2026-12-19T21:30:00Z"))).toBe("2026-12-19");
  });

  it("follows Egypt's summer time", () => {
    // In July Cairo is UTC+3, so 21:30 UTC is already the next day.
    expect(cairoDate(new Date("2026-07-01T21:30:00Z"))).toBe("2026-07-02");
  });
});
