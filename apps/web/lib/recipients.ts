// The recipient rule of Reply and Reply all in ONE pure place (T-350 review fix): the server's check (`checkRecipients`, lib/reply.ts) and the composer's chips use the SAME functions, so what is on screen is what is proposed.
// No server import here (the composer is a client component). Validation of the address SHAPE stays with each side (the server's zod rule; the client's regex); this is the normalisation: lower-case, no duplicates, an address in To is not in Cc.
export type Lists = { to: string[]; cc: string[] };

const lower = (a: string): string => a.trim().toLowerCase();

/** Lower-cased, duplicates removed, and an address that is in To removed from Cc. Order is kept (the first occurrence wins). */
export function normalizeLists(input: { to: readonly string[]; cc: readonly string[] }): Lists {
  const seen = new Set<string>();
  const pick = (list: readonly string[]): string[] => {
    const out: string[] = [];
    for (const raw of list) {
      const a = lower(raw);
      if (a === "" || seen.has(a)) continue;
      seen.add(a);
      out.push(a);
    }
    return out;
  };
  const to = pick(input.to);
  return { to, cc: pick(input.cc) };
}

/**
 * Adds addresses typed into one field: lower-cased; an address already in that field, or (for Cc) already in To, is REFUSED (returned in `refused`); adding to To removes the same address from Cc.
 * The result is always normalised, so what the chips show is exactly what `normalizeLists` would give the server.
 */
export function addRecipients(field: "to" | "cc", lists: Lists, raw: readonly string[]): { lists: Lists; refused: string[] } {
  let { to, cc } = lists;
  const refused: string[] = [];
  for (const r of raw) {
    const a = lower(r);
    if (a === "") continue;
    if (field === "to") {
      if (to.includes(a)) refused.push(a);
      else {
        to = [...to, a];
        cc = cc.filter((x) => x !== a);
      }
    } else if (to.includes(a) || cc.includes(a)) refused.push(a);
    else cc = [...cc, a];
  }
  return { lists: normalizeLists({ to, cc }), refused };
}

/** "Came from the email" (rule 9): true while ANY submitted To or Cc address is one of the mode's default addresses (the addresses that came from the mail's own headers). */
export function derivesFromMail(lists: { to: readonly string[]; cc: readonly string[] }, defaults: { to: readonly string[]; cc: readonly string[] }): boolean {
  const from = new Set([...defaults.to, ...defaults.cc].map(lower));
  return [...lists.to, ...lists.cc].some((a) => from.has(lower(a)));
}

export const sameLists = (a: { to: readonly string[]; cc: readonly string[] }, b: { to: readonly string[]; cc: readonly string[] }): boolean => {
  const eq = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v, i) => lower(v) === lower(y[i] ?? ""));
  return eq(a.to, b.to) && eq(a.cc, b.cc);
};
