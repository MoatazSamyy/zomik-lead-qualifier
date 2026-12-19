export type ChannelKind = "demo" | "whatsapp";

export interface Recipient {
  leadId: string;
  conversationId: string;
  /** Null only for a simulated lead with an invalid number. */
  phoneE164: string | null;
}

/**
 * A pre-approved template message. WhatsApp requires one whenever the buyer
 * has not written to us in the last 24 hours, which is always the case for
 * the opener of a form lead.
 */
export interface TemplateMessage {
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  /** The text the buyer sees, stored in the transcript. */
  renderedText: string;
}

export type SendFailureReason =
  | "not_on_whatsapp"
  | "window_closed"
  | "rate_limited"
  | "provider_error";

export type SendOutcome =
  | { ok: true; providerMessageId: string; billable: boolean }
  | {
      ok: false;
      reason: SendFailureReason;
      errorCode: string | null;
      retryable: boolean;
    };

export interface InboundMessage {
  /** Stored so a repeated delivery of the same message is ignored. */
  providerMessageId: string;
  fromPhoneE164: string;
  body: string;
  sentAt: Date;
}

export interface DeliveryUpdate {
  providerMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  errorCode: string | null;
  at: Date;
}

export interface InboundBatch {
  messages: InboundMessage[];
  statuses: DeliveryUpdate[];
}

/**
 * How the bot talks to a buyer.
 *
 * - DemoChannel: messages are stored in the database and shown in the chat UI.
 * - WhatsAppCloudChannel: the WhatsApp Cloud API. It also verifies the webhook
 *   signature, which is specific to that adapter and so not part of this port.
 */
export interface MessagingChannel {
  readonly kind: ChannelKind;

  /** Sends a template. Allowed at any time. Billable on WhatsApp. */
  sendTemplate(to: Recipient, template: TemplateMessage): Promise<SendOutcome>;

  /**
   * Sends free-form text. WhatsApp allows this only inside the customer
   * service window; outside it the channel sends nothing and returns
   * window_closed.
   */
  sendText(to: Recipient, body: string): Promise<SendOutcome>;

  /** Parses an already-verified inbound payload into messages and delivery updates. */
  parseInbound(payload: unknown): InboundBatch;
}
