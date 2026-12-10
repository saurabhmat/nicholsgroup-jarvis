// The fixed sentences of the "This company's Microsoft apps" card (T-403), keyed by the action's code. Client-safe on purpose: NO imports (same reason as monday-action-text.ts: the form is a client
// component and must not pull a server module into the browser bundle). The sentence shown after an action is chosen here from the code, never taken from a reply.
export const MICROSOFT_APP_TEXT = {
  forbidden: "You cannot manage this company's Microsoft apps",
  step_up_required: "Confirm with your authenticator code first",
  invalid: "The secret does not look right. It must be 1 to 256 characters with no spaces",
  not_set_up: "This company's settings name no app of this kind",
  unavailable: "The secret could not be saved, try again",
  saved: "The secret was stored",
} as const;
export type MicrosoftAppTextCode = keyof typeof MICROSOFT_APP_TEXT;
