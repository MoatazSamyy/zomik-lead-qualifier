/**
 * States of the conversation engine, one per lead.
 * The conversations.state CHECK constraint in the database holds the same
 * list; test/schema.test.ts fails if the two drift apart.
 */
export const LEAD_STATES = [
  "new",
  "opener_sent",
  "chatting",
  "qualified",
  "handed_off",
  "no_reply",
  "opted_out",
  "human_requested",
] as const;

export type LeadState = (typeof LEAD_STATES)[number];
