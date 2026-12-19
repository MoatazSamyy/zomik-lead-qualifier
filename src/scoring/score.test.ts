import { describe, expect, it } from "vitest";
import type { Score } from "@/domain/qualification";
import { loadInventory, parseInventory } from "@/kb/inventory";
import { SCORING } from "./config";
import { cheapestMatch, type ScoreInput, scoreLead } from "./score";

const inventory = loadInventory();

/** A complete, serious buyer: Hot. Each case changes what it is about. */
const HOT: ScoreInput = {
  buyOrRent: "Buy",
  area: "New Cairo",
  otherArea: null,
  purpose: "Live",
  unitType: "Apartment",
  timeline: "Within 1 month",
  budgetEgp: 7_000_000,
  optedOut: false,
  isJunk: false,
  junkReason: null,
  phoneValid: true,
  wentSilent: false,
};

const NOTHING: Partial<ScoreInput> = {
  buyOrRent: null,
  area: null,
  purpose: null,
  unitType: null,
  timeline: null,
  budgetEgp: null,
};

// Cheapest available units in kb/projects.json, which the cases below rely on:
//   for sale  New Cairo: apartment 6.0M, townhouse 12.5M, villa 19M
//             Sheikh Zayed: apartment 7.2M     New Capital: studio 2.1M, apartment 3.9M
//             North Coast: chalet 6.3M, twin house 19.5M, villa 26M (sold out)
//   for rent  New Cairo: apartment 55K, studio 25K     Sheikh Zayed: townhouse 70K, villa 110K (rented)

const cases: [name: string, change: Partial<ScoreInput>, score: Score, reason: RegExp][] = [
  // Hot
  ["all five answers, buying this month, budget above the cheapest apartment", {}, "Hot", /covers the cheapest match: Apartment in Zomik Heights, price from EGP 6,000,000/],
  ["buying in 1-3 months", { timeline: "1-3 months" }, "Hot", /Timeline is "1-3 months"/],
  ["a budget exactly at the cheapest price", { budgetEgp: 6_000_000 }, "Hot", /covers/],
  ["four of five answers: no unit type, compared with the cheapest in the area", { unitType: null }, "Hot", /4 of 5 answers/],
  ["four of five answers: no purpose", { purpose: null }, "Hot", /4 of 5 answers/],
  ["four of five answers: no area, compared with that unit type anywhere", { area: null, budgetEgp: 4_000_000 }, "Hot", /Apartment in Capital Park Residences, price from EGP 3,900,000/],
  ["Buy / Rent not known is treated as a purchase", { buyOrRent: null }, "Hot", /price from/],
  ["values in another letter case", { area: "new cairo", unitType: "APARTMENT", timeline: "within 1 month" }, "Hot", /covers/],
  ["a villa on the North Coast is sold out, so the area's cheapest available unit counts", { area: "North Coast", unitType: "Villa", budgetEgp: 20_000_000 }, "Hot", /Chalet in Sahel Bay/],
  ["a renter whose monthly budget covers the cheapest matching rental", { buyOrRent: "Rent", budgetEgp: 60_000 }, "Hot", /monthly rent from EGP 55,000/],
  ["a renter after a villa in Sheikh Zayed, which is rented: the townhouse counts", { buyOrRent: "Rent", area: "Sheikh Zayed", unitType: "Villa", budgetEgp: 80_000 }, "Hot", /Townhouse for rent in Sheikh Zayed \(rent-003\), monthly rent from EGP 70,000/],

  // Warm
  ["a budget one pound below the cheapest price", { budgetEgp: 5_999_999 }, "Warm", /within 20% below/],
  ["a budget exactly 20% below the cheapest price", { budgetEgp: 4_800_000 }, "Warm", /within 20% below/],
  ["buying in 3-6 months", { timeline: "3-6 months" }, "Warm", /Timeline is "3-6 months"/],
  ["the buyer would not give a budget", { budgetEgp: null }, "Warm", /Budget not known/],
  ["timeline not known", { timeline: null }, "Warm", /Timeline not known yet/],
  ["only three answers, however good", { purpose: null, unitType: null }, "Warm", /Only 3 of 5 answers/],
  ["an area the brokerage does not cover", { area: null, otherArea: "6th of October", budgetEgp: 10_000_000 }, "Warm", /No inventory in 6th of October/],
  ["an area on the list with nothing in the knowledge base", { area: "Ain Sokhna" }, "Warm", /No available inventory in this area/],
  ["a timeline value the config does not know", { timeline: "Next week" }, "Warm", /"Next week" is not one the scoring knows/],
  ["went silent, but after two answers", { ...NOTHING, purpose: "Invest", area: "New Cairo", wentSilent: true }, "Warm", /Only 2 of 5 answers/],
  ["a renter up to 20% under the cheapest matching rental", { buyOrRent: "Rent", budgetEgp: 45_000 }, "Warm", /within 20% below/],
  ["still chatting, nothing known yet", { ...NOTHING }, "Warm", /Only 0 of 5 answers/],

  // Cold
  ["a budget just over 20% below the cheapest price", { budgetEgp: 4_799_999 }, "Cold", /more than 20% below/],
  ["buying in 6+ months, whatever the budget", { timeline: "6+ months", budgetEgp: 30_000_000 }, "Cold", /Timeline is "6\+ months"/],
  ["just looking", { timeline: "Just looking" }, "Cold", /Timeline is "Just looking"/],
  ["a low budget beats an urgent timeline", { budgetEgp: 3_000_000 }, "Cold", /more than 20% below/],
  ["a studio in New Cairo is not for sale: compared with the area", { unitType: "Studio", budgetEgp: 3_000_000 }, "Cold", /Apartment in Zomik Heights/],
  ["never replied", { ...NOTHING, wentSilent: true }, "Cold", /never answered a question/],
  ["went silent after one answer", { ...NOTHING, purpose: "Live", wentSilent: true }, "Cold", /stopped replying after 1 answer/],
  ["a renter far under the cheapest matching rental", { buyOrRent: "Rent", budgetEgp: 30_000 }, "Cold", /more than 20% below/],

  // Junk
  ["an invalid phone number", { phoneValid: false }, "Junk", /not a valid Egyptian mobile/],
  ["opted out, however good the answers", { optedOut: true }, "Junk", /asked not to be contacted/],
  ["a broker", { isJunk: true, junkReason: "broker_or_competitor" }, "Junk", /broker or competitor/],
  ["a wrong number", { ...NOTHING, isJunk: true, junkReason: "wrong_number" }, "Junk", /Wrong number/],
  ["abuse", { isJunk: true, junkReason: "abusive" }, "Junk", /abusive/],
  ["junk with no reason given", { isJunk: true }, "Junk", /Not a property inquiry/],
  ["junk beats cold", { timeline: "Just looking", optedOut: true }, "Junk", /asked not to be contacted/],
];

describe("scoreLead", () => {
  it.each(cases)("%s", (_name, change, score, reason) => {
    const result = scoreLead({ ...HOT, ...change }, inventory);
    expect(result.score).toBe(score);
    expect(result.reasons.join(" | ")).toMatch(reason);
  });

  it("has at least 25 cases", () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
  });

  it("always says why", () => {
    for (const [, change] of cases) {
      expect(scoreLead({ ...HOT, ...change }, inventory).reasons.length).toBeGreaterThan(0);
    }
  });

  it("counts purpose, area, unit type, timeline and budget", () => {
    expect(scoreLead(HOT, inventory).fieldsCollected).toBe(5);
    expect(scoreLead({ ...HOT, ...NOTHING }, inventory).fieldsCollected).toBe(0);
    // Buy / Rent is not one of the five.
    expect(scoreLead({ ...HOT, buyOrRent: null }, inventory).fieldsCollected).toBe(5);
  });

  it("gives every reason when more than one applies", () => {
    const result = scoreLead(
      { ...HOT, timeline: "Just looking", budgetEgp: 1_000_000 },
      inventory,
    );
    expect(result.reasons).toHaveLength(2);
  });

  it("follows the thresholds in the config", () => {
    const strict = { ...SCORING, minFieldsForHot: 5, warmShortfallPercent: 10 };
    expect(scoreLead({ ...HOT, purpose: null }, inventory, strict).score).toBe("Warm");
    expect(scoreLead({ ...HOT, budgetEgp: 5_400_000 }, inventory, strict).score).toBe("Warm");
    expect(scoreLead({ ...HOT, budgetEgp: 5_399_999 }, inventory, strict).score).toBe("Cold");

    const patient = { ...SCORING, hotTimelines: [...SCORING.hotTimelines, "3-6 months"], warmTimelines: [] };
    expect(scoreLead({ ...HOT, timeline: "3-6 months" }, inventory, patient).score).toBe("Hot");
  });

  it("is pure: the same input gives the same result and nothing is changed", () => {
    const input = { ...HOT };
    const first = scoreLead(input, inventory);
    expect(scoreLead(input, inventory)).toEqual(first);
    expect(input).toEqual(HOT);
  });
});

describe("cheapestMatch", () => {
  it.each([
    ["the unit type in the area", { rent: false, area: "Sheikh Zayed", unitType: "Twin house" }, 15_500_000, "area and unit type"],
    ["the area when the type is not known", { rent: false, area: "New Capital", unitType: null }, 2_100_000, "area"],
    ["the area when the type is not sold there", { rent: false, area: "New Capital", unitType: "Villa" }, 2_100_000, "area"],
    ["the type anywhere when the area is not known", { rent: false, area: null, unitType: "Villa" }, 19_000_000, "unit type"],
    ["everything when nothing is known", { rent: false, area: null, unitType: null }, 2_100_000, "all inventory"],
    ["rentals for a renter", { rent: true, area: "New Cairo", unitType: "Studio" }, 25_000, "area and unit type"],
    ["a seasonal rental still counts as available", { rent: true, area: "North Coast", unitType: "Chalet" }, 90_000, "area and unit type"],
    ["the cheapest rental of all", { rent: true, area: null, unitType: null }, 25_000, "all inventory"],
  ] as const)("matches %s", (_name, want, price, basis) => {
    expect(cheapestMatch(inventory, want)).toMatchObject({ price, basis });
  });

  it("returns nothing for an area with no available inventory", () => {
    expect(cheapestMatch(inventory, { rent: false, area: "Maadi", unitType: "Apartment" })).toBeNull();
    expect(cheapestMatch(inventory, { rent: true, area: "Maadi", unitType: null })).toBeNull();
  });

  it("leaves out sold-out and rented units", () => {
    const soldOut = cheapestMatch(inventory, { rent: false, area: "North Coast", unitType: "Villa" });
    expect(soldOut).toMatchObject({ price: 6_300_000, basis: "area", label: "Chalet in Sahel Bay" });
    const rented = cheapestMatch(inventory, { rent: true, area: null, unitType: "Villa" });
    expect(rented).toMatchObject({ price: 25_000, basis: "all inventory" });
  });
});

describe("the inventory file", () => {
  it("loads kb/projects.json with its four projects and six rentals", () => {
    expect(inventory.projects_for_sale.map((p) => p.name)).toEqual([
      "Zomik Heights",
      "Palm Gate",
      "Capital Park Residences",
      "Sahel Bay",
    ]);
    expect(inventory.units_for_rent).toHaveLength(6);
    expect(inventory.brokerage.name).toBe("Demo Brokerage");
  });

  it("refuses a file with a price typed as text, naming where", () => {
    const broken = structuredClone(inventory) as unknown as {
      projects_for_sale: { units: { starting_price: unknown }[] }[];
    };
    broken.projects_for_sale[1].units[0].starting_price = "7,200,000";
    expect(() => parseInventory(broken)).toThrow(
      /kb\/projects\.json cannot be used:\n- projects_for_sale\.1\.units\.0\.starting_price/,
    );
  });

  it("refuses a file with no projects", () => {
    expect(() => parseInventory({ ...inventory, projects_for_sale: [] })).toThrow(/projects_for_sale/);
  });
});
