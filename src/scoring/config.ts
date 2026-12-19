/**
 * Every threshold the scoring uses. Change the numbers here, nowhere else.
 */
export interface ScoringConfig {
  /** Timelines that can make a lead Hot. */
  hotTimelines: string[];
  /** Timelines that keep a lead at Warm. */
  warmTimelines: string[];
  /** Timelines that make a lead Cold. */
  coldTimelines: string[];
  /** Of purpose, area, unit type, timeline and budget: how many a Hot lead needs. */
  minFieldsForHot: number;
  /**
   * How far below the cheapest matching inventory a budget may be, in
   * percent, and still be Warm. Further below is Cold.
   */
  warmShortfallPercent: number;
  /** A buyer who goes silent with fewer answers than this is Cold. */
  minAnswersBeforeSilence: number;
  /** The Buy / Rent value that means renting. Any other value, or none, is a purchase. */
  rentValue: string;
  /** Availability values that take a unit out of the price comparison. */
  unavailable: string[];
}

export const SCORING: ScoringConfig = {
  hotTimelines: ["Within 1 month", "1-3 months"],
  warmTimelines: ["3-6 months"],
  coldTimelines: ["6+ months", "Just looking"],
  minFieldsForHot: 4,
  warmShortfallPercent: 20,
  minAnswersBeforeSilence: 2,
  rentValue: "Rent",
  unavailable: ["Sold out", "Rented"],
};
