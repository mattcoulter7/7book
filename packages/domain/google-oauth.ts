// All integrations can share one Google web OAuth client. Keep the older
// per-integration settings for installations which already have separate clients.
export function googleOAuthClient(service: "CALENDAR" | "PICKER" | "DRIVE") {
  const sharedId = process.env.GOOGLE_CLIENT_ID?.trim();
  const sharedSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (sharedId && sharedSecret) return { clientId: sharedId, clientSecret: sharedSecret };
  const clientId = process.env[`GOOGLE_${service}_CLIENT_ID`]?.trim();
  const clientSecret = process.env[`GOOGLE_${service}_CLIENT_SECRET`]?.trim();
  if (clientId) return { clientId, clientSecret: clientSecret ??
    (clientId === process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim() ? process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() : undefined) };
  return { clientId: process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim(), clientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() };
}
