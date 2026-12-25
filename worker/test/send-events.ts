// Email Sending events as Cloudflare publishes them:
// https://developers.cloudflare.com/queues/event-subscriptions/events-schemas/ (read 2026-12-24).
const DETAIL = {
  delivered: { terminal: true, delivery: { status: "delivered", provider: "gmail", deliveryTimeMs: 1200, smtpStatusCode: "250", smtpEnhancedStatusCode: "2.0.0", smtpResponse: "250 2.0.0 OK" } },
  deferred: {
    terminal: false,
    delivery: { status: "deferred", provider: "external_smtp", deliveryTimeMs: 1200, smtpStatusCode: "451", smtpEnhancedStatusCode: "4.2.0", smtpResponse: "451 4.2.0 try again later" },
    bounce: { type: "soft", classification: "temporary_failure", reason: "try again later" },
  },
  bounced: {
    terminal: true,
    delivery: { status: "bounced", provider: "external_smtp", deliveryTimeMs: 1200, smtpStatusCode: "550", smtpEnhancedStatusCode: "5.1.1", smtpResponse: "550 5.1.1 no such user" },
    bounce: { type: "hard", classification: "permanent_failure", reason: "no such user" },
  },
  failed: { terminal: true, delivery: { status: "failed" }, failure: { reason: "delivery_failed" } },
  rejected: { terminal: true, delivery: { status: "rejected" }, rejection: { reason: "suppressed", party: "recipient", detail: "recipient is suppressed" } },
  complained: { terminal: true, delivery: { status: "complained" }, complaint: { type: "abuse" } },
};

export function sendEvent(short: keyof typeof DETAIL, payload: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: `cf.email.sending.message.${short}`,
    source: { type: "email.sending", zoneId: "zone-1", domain: "example.com" },
    payload: { eventId: "event-1", messageId: "message-1", sender: "alice@example.com", recipient: "carol@other.test", ...(short === "complained" ? {} : { subject: "Private subject" }), ...DETAIL[short], ...payload },
    metadata: { accountId: "account-1", eventSubscriptionId: "subscription-1", eventSchemaVersion: 1, eventTimestamp: "2026-12-24T00:00:00.000Z" },
  };
}
