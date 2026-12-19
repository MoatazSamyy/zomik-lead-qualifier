export type LeadSourceKind = "demo" | "meta_lead_form" | "website_form";

/** A lead as it enters the system, before dedupe, a Lead ID or any message. */
export interface IncomingLead {
  /** Exact value of the sheet's Source dropdown, for example "Facebook lead form". */
  source: string;
  campaign: string | null;
  name: string | null;
  /** The phone exactly as received. The core normalises it to E.164, not the adapter. */
  phoneRaw: string;
  /** Area the form or campaign implies. A hint for the opener, not an answer from the buyer. */
  areaHint: string | null;
  /** The provider's own ID for this lead (Meta leadgen ID, form submission ID). */
  externalId: string | null;
  receivedAt: Date;
  /** Simulated leads get SIM- Lead IDs. */
  simulated: boolean;
  /** Original payload, kept for audit. */
  raw: unknown;
}

/**
 * Turns one provider-specific input into leads.
 *
 * - DemoLeadSource: a "New lead" click or the persona generator.
 * - MetaLeadFormSource: one leadgen webhook entry, then a fetch of the lead by ID.
 * - WebsiteFormSource: one signed POST body.
 *
 * Checking a webhook signature is the adapter's own job and happens before
 * receive() is called.
 */
export interface LeadSource<TInput> {
  readonly kind: LeadSourceKind;
  receive(input: TInput): Promise<IncomingLead[]>;
}
