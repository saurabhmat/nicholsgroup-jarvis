// The fixed sentences of the Monday row's actions (T-378; spec 6.4), keyed by the action's code. Client-safe on purpose: NO imports. The buttons (a client component) choose the sentence
// from the code here; `lib/monday-connection.ts` (server) uses the same table. Importing the table from the server module pulled `next/headers` and `server-only` code into the browser
// bundle, which the production build refuses (the failed deploy of Dec 7, 2026); `tests/client-server-boundary.test.ts` keeps that from coming back.
export const MONDAY_ACTION_TEXT = {
  forbidden: "You cannot manage this connection",
  step_up_required: "Confirm with your authenticator code first",
  invalid: "The Monday token does not look right",
  rejected: "Monday refused this token",
  unavailable: "Monday did not answer, try again",
  already_connected: "Monday is already connected for this company",
  not_connected: "Monday is not connected for this company",
  other_user: "This token belongs to a different Monday user. Disconnect first",
  not_set_up: "This company has no Monday settings",
  too_soon: "Checked a moment ago, try again in half a minute",
  daily_limit: "Monday's daily limit is reached, try again after midnight UTC",
  connected: "Monday is connected",
  replaced: "The Monday token was replaced",
  disconnected: "Disconnected. To end the token itself, regenerate it in Monday (Developers, My access tokens)",
  checked: "Monday accepted the token",
} as const;
export type MondayActionCode = keyof typeof MONDAY_ACTION_TEXT;
