// The 6-digit codes of sign-in (the emailed code and the authenticator code), T-384. Pure: used by the code form in
// the browser and by the server actions, so a code pasted with spaces, a hyphen or a line break is read the same
// way with and without JavaScript.

export const CODE_LENGTH = 6;

/** The digits of what was typed or pasted, at most six. Everything that is not a digit is dropped. */
export function cleanCode(raw: unknown): string {
  return (typeof raw === "string" ? raw : "").replace(/\D/g, "").slice(0, CODE_LENGTH);
}

/** Seconds a person waits before another code can be emailed to the same address (the auth service's own limit). */
export const RESEND_WAIT_S = 60;
