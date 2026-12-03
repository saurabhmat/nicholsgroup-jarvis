// The Mail page composer's unsent text (T-350): sessionStorage only, in the existing draft store's namespace mechanism (expiry, lane + user in the key, cleared at sign-out through DRAFT_NAMESPACES).
// The item id is `<message id>:<mode>`, so a Reply, a Reply all and a Forward of the same mail keep their own text. Written only when the company stores outbound drafts (rule 6, D-19): the caller checks `storesDrafts`.
import type { ComposeMode } from "./reply";
import { draftNamespace, type StoredReplyDraft } from "./reply-draft-store";

const MAX_BODY = 100_000;
const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);

/** Unsent edits of the composer: 24 hours. `serverVersion` is the proposal hash the edits were made against ("none" without one). */
export const mailComposeDrafts = draftNamespace<StoredReplyDraft>("mail-compose", {
  ttlMs: 24 * 3_600_000,
  validate(v) {
    const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
    if (!o) return null;
    const to = str(o.to, 5000);
    const cc = str(o.cc, 5000);
    const body = str(o.body, MAX_BODY);
    const serverVersion = str(o.serverVersion, 128);
    return to === null || cc === null || body === null || serverVersion === null ? null : { to, cc, body, serverVersion };
  },
});

export const draftItem = (messageId: string, mode: ComposeMode): string => `${messageId}:${mode}`;
