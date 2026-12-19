/**
 * Settings for reading a conversation with the extraction model.
 */
export const EXTRACTION = {
  /**
   * Amounts outside these ranges are treated as a misreading and left blank
   * rather than written to the sheet. EGP; rent is per month.
   */
  plausibleBudget: {
    buy: { min: 100_000, max: 2_000_000_000 },
    rent: { min: 1_000, max: 2_000_000 },
  },
  plausibleSizeSqm: { min: 15, max: 10_000 },

  /** Thinking counts toward this, so it leaves room for both. */
  maxTokens: 4_096,
  /** The model reads a short chat and fills a form; it does not need to think hard. */
  effort: "low",
  /** The buyer is waiting for a reply, so a slow call is abandoned. */
  timeoutMs: 20_000,
  /** Retries of rate limits, overloads and network errors, done by the SDK. */
  maxRetries: 2,

  /** Only the most recent messages are sent; a conversation ends long before this. */
  maxMessages: 60,
  /** A longer message is cut; WhatsApp allows up to 4,096 characters. */
  maxMessageChars: 1_000,
} as const;
