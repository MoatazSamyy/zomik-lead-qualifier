import {
  type Extraction,
  type JunkReason,
  type Score,
  sameValue,
} from "@/domain/qualification";
import type { Inventory } from "@/kb/inventory";
import { SCORING, type ScoringConfig } from "./config";

/**
 * Scores a lead. A pure function: the same answers, inventory and config
 * always give the same score, and nothing here reads a clock, a database or
 * a model.
 *
 * In order:
 *   Junk  invalid number, opted out, or not a real buyer.
 *   Cold  a far-off or "just looking" timeline, a budget more than 20% below
 *         the cheapest matching inventory, or silence after fewer than two
 *         answers.
 *   Hot   buying within three months, a budget at or above the cheapest
 *         matching inventory, and at least four of the five answers.
 *   Warm  everyone else: a real buyer with something missing.
 */

export interface ScoreInput {
  buyOrRent: string | null;
  area: string | null;
  /** An area the buyer named that is not one the brokerage covers. */
  otherArea: string | null;
  purpose: string | null;
  unitType: string | null;
  timeline: string | null;
  /** Total price in EGP; for a renter, the monthly rent. */
  budgetEgp: number | null;
  optedOut: boolean;
  isJunk: boolean;
  junkReason: JunkReason | null;
  /** False when the lead's number is not a valid Egyptian mobile. */
  phoneValid: boolean;
  /** True when the conversation was closed because the buyer stopped replying. */
  wentSilent: boolean;
}

export type FloorBasis = "area and unit type" | "area" | "unit type" | "all inventory";

/** The cheapest thing the brokerage could offer this buyer. */
export interface PriceFloor {
  /** EGP. A monthly rent when the buyer is renting. */
  price: number;
  /** What the price was matched on. */
  basis: FloorBasis;
  /** The unit, for people to read: "Apartment in Zomik Heights". */
  label: string;
}

export interface ScoreResult {
  score: Score;
  /** Why, in plain words. Shown beside the chat in /demo. */
  reasons: string[];
  /** How many of purpose, area, unit type, timeline and budget are known. */
  fieldsCollected: number;
  /** Null when there is nothing to compare the budget with. */
  floor: PriceFloor | null;
}

interface Offer {
  area: string;
  type: string;
  price: number;
  availability: string;
  label: string;
}

function offers(inventory: Inventory, rent: boolean): Offer[] {
  if (rent) {
    return inventory.units_for_rent.map((unit) => ({
      area: unit.area,
      type: unit.type,
      price: unit.monthly_rent,
      availability: unit.availability,
      label: `${unit.type} for rent in ${unit.area} (${unit.id})`,
    }));
  }
  return inventory.projects_for_sale.flatMap((project) =>
    project.units.map((unit) => ({
      area: project.area,
      type: unit.type,
      price: unit.starting_price,
      availability: unit.availability,
      label: `${unit.type} in ${project.name}`,
    })),
  );
}

/**
 * The cheapest available unit that matches what the buyer wants.
 *
 * With an area: the unit type in that area, or failing that anything in the
 * area. Null if the brokerage has nothing available there.
 * Without an area: the unit type anywhere, or failing that anything at all.
 */
export function cheapestMatch(
  inventory: Inventory,
  want: { rent: boolean; area: string | null; unitType: string | null },
  config: ScoringConfig = SCORING,
): PriceFloor | null {
  const available = offers(inventory, want.rent).filter(
    (offer) => !config.unavailable.some((value) => sameValue(value, offer.availability)),
  );
  const inArea = (offer: Offer) => sameValue(offer.area, want.area);
  const ofType = (offer: Offer) => sameValue(offer.type, want.unitType);

  const tiers: [FloorBasis, Offer[]][] =
    want.area !== null
      ? [
          ["area and unit type", available.filter((o) => inArea(o) && ofType(o))],
          ["area", available.filter(inArea)],
        ]
      : [
          ["unit type", available.filter(ofType)],
          ["all inventory", available],
        ];

  for (const [basis, matches] of tiers) {
    if (matches.length === 0) continue;
    const cheapest = matches.reduce((a, b) => (b.price < a.price ? b : a));
    return { price: cheapest.price, basis, label: cheapest.label };
  }
  return null;
}

const JUNK_TEXT: Record<JunkReason, string> = {
  abusive: "The messages are abusive, with no real inquiry",
  broker_or_competitor: "A broker or competitor, not a buyer",
  wrong_number: "Wrong number: this person did not ask about a property",
  not_a_property_inquiry: "Not a property inquiry",
};

const egp = (amount: number) => `EGP ${Math.round(amount).toLocaleString("en-US")}`;

export function scoreLead(
  input: ScoreInput,
  inventory: Inventory,
  config: ScoringConfig = SCORING,
): ScoreResult {
  const fieldsCollected = [
    input.purpose,
    input.area,
    input.unitType,
    input.timeline,
    input.budgetEgp,
  ].filter((value) => value !== null).length;

  const rent = sameValue(input.buyOrRent, config.rentValue);
  const uncovered = input.area === null && input.otherArea !== null;
  const floor = uncovered
    ? null
    : cheapestMatch(inventory, { rent, area: input.area, unitType: input.unitType }, config);
  const result = (score: Score, reasons: string[]): ScoreResult => ({
    score,
    reasons,
    fieldsCollected,
    floor,
  });

  // Junk
  const junk: string[] = [];
  if (!input.phoneValid) junk.push("The phone number is not a valid Egyptian mobile");
  if (input.optedOut) junk.push("The buyer asked not to be contacted");
  if (input.isJunk) junk.push(JUNK_TEXT[input.junkReason ?? "not_a_property_inquiry"]);
  if (junk.length > 0) return result("Junk", junk);

  const { budgetEgp, timeline } = input;
  const listed = (list: string[]) => list.some((value) => sameValue(value, timeline));
  const what = rent ? "monthly rent" : "price";
  // Whole-number arithmetic, so a budget exactly on a threshold lands on the right side.
  const shortfallAllowed = (price: number) => price * (100 - config.warmShortfallPercent);

  // Cold
  const cold: string[] = [];
  if (listed(config.coldTimelines)) cold.push(`Timeline is "${timeline}"`);
  if (floor && budgetEgp !== null && budgetEgp * 100 < shortfallAllowed(floor.price)) {
    cold.push(
      `Budget ${egp(budgetEgp)} is more than ${config.warmShortfallPercent}% below the cheapest match: ${floor.label}, ${what} from ${egp(floor.price)}`,
    );
  }
  if (input.wentSilent && fieldsCollected < config.minAnswersBeforeSilence) {
    cold.push(
      fieldsCollected === 0
        ? "The buyer never answered a question"
        : `The buyer stopped replying after ${fieldsCollected} answer`,
    );
  }
  if (cold.length > 0) return result("Cold", cold);

  // Hot
  const soon = listed(config.hotTimelines);
  const affordable = floor !== null && budgetEgp !== null && budgetEgp >= floor.price;
  if (soon && affordable && fieldsCollected >= config.minFieldsForHot) {
    return result("Hot", [
      `Timeline is "${timeline}"`,
      `Budget ${egp(budgetEgp)} covers the cheapest match: ${floor.label}, ${what} from ${egp(floor.price)}`,
      `${fieldsCollected} of 5 answers collected`,
    ]);
  }

  // Warm: say what kept it from Hot.
  const warm: string[] = [];
  if (timeline === null) warm.push("Timeline not known yet");
  else if (listed(config.warmTimelines)) warm.push(`Timeline is "${timeline}"`);
  else if (!soon) warm.push(`Timeline "${timeline}" is not one the scoring knows`);

  if (budgetEgp === null) warm.push("Budget not known");
  else if (uncovered) warm.push(`No inventory in ${input.otherArea} to compare the budget with`);
  else if (floor === null) warm.push("No available inventory in this area to compare the budget with");
  else if (budgetEgp < floor.price) {
    warm.push(
      `Budget ${egp(budgetEgp)} is within ${config.warmShortfallPercent}% below the cheapest match: ${floor.label}, ${what} from ${egp(floor.price)}`,
    );
  }

  if (fieldsCollected < config.minFieldsForHot) {
    warm.push(`Only ${fieldsCollected} of 5 answers collected`);
  }
  return result("Warm", warm);
}

/** What the scoring needs to know about a lead besides its answers. */
export interface LeadFacts {
  /** False when the lead's number is not a valid Egyptian mobile. */
  phoneValid: boolean;
  /** True when the conversation was closed because the buyer stopped replying. */
  wentSilent: boolean;
}

/** Scores the answers read from a conversation. */
export function scoreExtraction(
  extraction: Extraction,
  lead: LeadFacts,
  inventory: Inventory,
  config: ScoringConfig = SCORING,
): ScoreResult {
  return scoreLead(
    {
      buyOrRent: extraction.buyOrRent,
      area: extraction.area,
      otherArea: extraction.otherArea,
      purpose: extraction.purpose,
      unitType: extraction.unitType,
      timeline: extraction.timeline,
      budgetEgp: extraction.budgetEgp,
      optedOut: extraction.optedOut,
      isJunk: extraction.isJunk,
      junkReason: extraction.junkReason,
      phoneValid: lead.phoneValid,
      wentSilent: lead.wentSilent,
    },
    inventory,
    config,
  );
}
