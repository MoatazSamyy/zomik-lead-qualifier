export type AlertKind =
  | "new_lead"
  | "hot_not_called"
  | "human_requested"
  | "repeat_lead"
  | "no_whatsapp";

/** The five answers, as exact sheet values. Null means the buyer did not say. */
export interface QualificationAnswers {
  purpose: string | null;
  buyOrRent: string | null;
  area: string | null;
  unitType: string | null;
  sizeSqm: number | null;
  timeline: string | null;
  budgetEgp: number | null;
  paymentMethod: string | null;
}

export interface AgentAlert {
  kind: AlertKind;
  /** Lead ID as shown in the sheet, for example L-00042. */
  leadId: string;
  leadName: string | null;
  phoneE164: string | null;
  score: string | null;
  answers: QualificationAnswers;
  /** Two lines, in Arabic. */
  summary: string;
  transcriptUrl: string;
  /** Hot leads and escalations. */
  urgent: boolean;
}

export interface AlertRecipient {
  name: string;
  phoneE164: string | null;
}

export type NotifyOutcome =
  | { ok: true; providerMessageId: string | null }
  | { ok: false; error: string; retryable: boolean };

/**
 * How an agent hears about a lead.
 *
 * - DemoNotifier: stores the alert for the alerts panel in the UI.
 * - WhatsAppNotifier: sends it to the agent's own WhatsApp number.
 */
export interface AgentNotifier {
  readonly kind: "demo" | "whatsapp";
  notify(to: AlertRecipient, alert: AgentAlert): Promise<NotifyOutcome>;
}
