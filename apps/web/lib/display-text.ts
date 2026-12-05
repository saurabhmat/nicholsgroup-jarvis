// Display-safe text, in a module of its own (no imports) so the Mail cleaner and the client frame can use it without pulling in the inbox's server code.
// Bidi overrides/isolates and control characters (except tab and newline) can make text read differently on screen.
const SPOOF = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
/** Display-safe text: React escapes HTML; this removes characters that could disguise what the text says. */
export const displayText = (v: string): string => v.replace(SPOOF, "");
