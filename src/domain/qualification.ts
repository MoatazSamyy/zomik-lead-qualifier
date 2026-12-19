/**
 * What qualifying a lead produces: the answers pulled out of the
 * conversation, and the score.
 */

/**
 * The dropdown values each answer may take. At runtime these come from the
 * sheet's Lists tab (SheetLists has the same fields), so a value the team
 * adds there is offered to the model on the next read.
 */
export interface FieldOptions {
  buyOrRent: string[];
  area: string[];
  purpose: string[];
  unitType: string[];
  paymentMethod: string[];
  timeline: string[];
}

/**
 * The lists as the brief gives them. Used by tests, and by the app only
 * until the Lists tab has been read (for example while Google is
 * unreachable), so a lead is never left unqualified. The sheet stays the
 * authority: the sync checks every value against Lists before writing it.
 */
export const FALLBACK_FIELD_OPTIONS: FieldOptions = {
  buyOrRent: ["Buy", "Rent"],
  area: ["New Cairo", "Sheikh Zayed", "New Capital", "North Coast"],
  purpose: ["Live", "Invest"],
  unitType: [
    "Apartment",
    "Villa",
    "Townhouse",
    "Twin house",
    "Chalet",
    "Studio",
    "Commercial",
  ],
  paymentMethod: ["Cash", "Installments"],
  timeline: [
    "Within 1 month",
    "1-3 months",
    "3-6 months",
    "6+ months",
    "Just looking",
  ],
};

export const SCORES = ["Hot", "Warm", "Cold", "Junk"] as const;
export type Score = (typeof SCORES)[number];

export const JUNK_REASONS = [
  "abusive",
  "broker_or_competitor",
  "wrong_number",
  "not_a_property_inquiry",
] as const;
export type JunkReason = (typeof JUNK_REASONS)[number];

export const CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];

export const LANGUAGES = ["ar", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

/**
 * The answers read from a conversation. Null means the buyer has not said.
 * Dropdown fields hold a value exactly as the lists spell it, or null.
 */
export interface Extraction {
  buyOrRent: string | null;
  area: string | null;
  purpose: string | null;
  unitType: string | null;
  sizeSqm: number | null;
  /** Total price in EGP the buyer can pay. For a renter, the monthly rent. */
  budgetEgp: number | null;
  paymentMethod: string | null;
  timeline: string | null;
  wantsHuman: boolean;
  optedOut: boolean;
  isJunk: boolean;
  confidence: Confidence;

  // Beyond the brief's list, for columns the database already has.
  /** A project the buyer named, as the knowledge base spells it. */
  project: string | null;
  /** The area the buyer wants, in their words, when it is not on the list. */
  otherArea: string | null;
  /** The bot asked for a budget and the buyer would not give one. */
  budgetDeclined: boolean;
  junkReason: JunkReason | null;
  /** The language of the buyer's latest message. The bot replies in it. */
  language: Language;
}

/** What is known before the buyer has said anything. */
export function emptyExtraction(): Extraction {
  return {
    buyOrRent: null,
    area: null,
    purpose: null,
    unitType: null,
    sizeSqm: null,
    budgetEgp: null,
    paymentMethod: null,
    timeline: null,
    wantsHuman: false,
    optedOut: false,
    isJunk: false,
    confidence: "high",
    project: null,
    otherArea: null,
    budgetDeclined: false,
    junkReason: null,
    language: "ar",
  };
}

const fold = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The list's own spelling of a value, matched without regard to case or
 * spacing. Null when the value is not on the list.
 */
export function onList(list: readonly string[], value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const wanted = fold(value);
  if (wanted === "") return null;
  return list.find((entry) => fold(entry) === wanted) ?? null;
}

/** True when two dropdown values are the same apart from case and spacing. */
export function sameValue(a: string | null | undefined, b: string | null | undefined): boolean {
  return a != null && b != null && fold(a) === fold(b);
}

/** The six answer lists out of a larger set, such as the sheet's Lists tab. */
export function fieldOptionsFrom(lists: FieldOptions): FieldOptions {
  return {
    buyOrRent: lists.buyOrRent,
    area: lists.area,
    purpose: lists.purpose,
    unitType: lists.unitType,
    paymentMethod: lists.paymentMethod,
    timeline: lists.timeline,
  };
}
