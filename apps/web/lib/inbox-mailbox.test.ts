// T-327 (D-86) and T-328 (app part): the company Inbox loader names the mailbox when the person has two or more (whatever their kind), keeps one-mailbox lists as they were, and narrows to one mailbox only when the
// connection id from the address is one of the caller's own mail connections of THAT company as Coverage lists them. Synthetic rows; the fake client answers like the database for one person.
import { describe, expect, it } from "vitest";
import { needsSourceLabels } from "@nichols/briefing/domain";
import { inboxFor, loadInbox, mailboxesFor, mailboxIdOf } from "./inbox";

type Call = { fn: string; args: Record<string, unknown> };
const client = (cov: unknown, calls: Call[] = [], list: unknown = [row("m-1", "c1")]) => ({
  schema: () => ({ rpc: (fn: string, args: Record<string, unknown>) => (calls.push({ fn, args }), Promise.resolve(fn === "briefing_coverage" ? (cov === "fail" ? { data: null, error: { message: "x" } } : { data: cov, error: null }) : { data: list, error: null })) }),
});
const C1 = "00000000-0000-4000-8000-0000000d0001";
const C2 = "00000000-0000-4000-8000-0000000d0002";
const OTHER = "00000000-0000-4000-8000-0000000d0999";
function row(id: string, connection: string) {
  return { message_id: id, connection_id: connection, from_name: "Ann", from_address: "ann@acme.example.test", subject: "S", received_at: "2026-11-20T12:00:00Z", is_read: false, is_important: false, is_starred: false, has_attachments: false, source_url: null };
}
const cov = (id: string, account: string, provider = "google") => ({ stream: "mail", account, connection_id: id, provider, status: "active", configured: true, last_sync_at: "2026-11-20T12:00:00Z", error_kind: null });
const TWO_GOOGLE = [cov(C1, "one@alpha.example.test"), cov(C2, "two@alpha.example.test")];

describe("D-86: the company Inbox names the mailbox with two or more mailboxes, whatever their kind", () => {
  it("two Google mailboxes: every row says which one; one Google mailbox: no label (unchanged)", async () => {
    const two = await loadInbox(client(TWO_GOOGLE, [], [row("m-1", C1), row("m-2", C2)]) as never, "AA", "all", null);
    expect(two.rows.map((r) => r.source?.label)).toEqual(["Gmail · one@alpha.example.test", "Gmail · two@alpha.example.test"]);
    expect(two.rows.map((r) => r.connectionId)).toEqual([C1, C2]); // T-365: the row's own mailbox id rides on the row (data-mailbox: the filter preview hides rows of other mailboxes); never drawn
    const one = await loadInbox(client([cov(C1, "one@alpha.example.test")], [], [row("m-1", C1)]) as never, "AA", "all", null);
    expect(one.rows[0]?.source).toBeUndefined();
    expect("connectionId" in (one.rows[0] ?? {})).toBe(false); // one mailbox: nothing more than before
    expect(one.labelled).toBeUndefined();
  });

  it("the shared rule that Home and Calendar use is unchanged: Google only needs no label", () => {
    expect(needsSourceLabels(["google", "google"])).toBe(false);
    expect(needsSourceLabels(["google", "microsoft"])).toBe(true);
  });

  it("the group asks for every label and the row's connection (option); the default of the loader is unchanged", async () => {
    const v = await loadInbox(client([cov(C1, "one@alpha.example.test")], [], [row("m-1", C1)]) as never, "AA", "all", null, { allSources: true });
    expect(v.rows[0]?.source?.label).toBe("Gmail · one@alpha.example.test");
    expect(v.rows[0]?.connectionId).toBe(C1);
    expect(v.mailboxes).toEqual([{ connectionId: C1, provider: "google", account: "one@alpha.example.test" }]);
  });
});

describe("T-328: a mailbox chosen in the address", () => {
  it("no mailbox chosen: the call carries no p_connection key (byte for byte what it was)", async () => {
    const calls: Call[] = [];
    await loadInbox(client(TWO_GOOGLE, calls) as never, "AA", "all", null);
    expect(calls.find((c) => c.fn === "inbox_messages")?.args).toEqual({ p_lane: "AA", p_filter: "all", p_limit: 50 });
  });

  it("a mailbox of the caller's own in THIS company is passed after Coverage answered, and the view says which one", async () => {
    const calls: Call[] = [];
    const v = await loadInbox(client(TWO_GOOGLE, calls) as never, "AA", "unread", { before: "2026-11-06T12:00:00.000Z", id: "m0" }, { mailbox: C2 });
    expect(calls.map((c) => c.fn)).toEqual(["briefing_coverage", "inbox_messages"]);
    expect(calls[1]?.args).toEqual({ p_lane: "AA", p_filter: "unread", p_limit: 50, p_before: "2026-11-06T12:00:00.000Z", p_before_id: "m0", p_connection: C2 });
    expect(v.chosen).toBe(C2);
    expect(v.mailboxes?.map((m) => m.account)).toEqual(["one@alpha.example.test", "two@alpha.example.test"]);
  });

  it("an id Coverage does not list (another company's, another person's, unknown) or a Coverage failure: all mailboxes, nothing passed, nothing echoed", async () => {
    for (const cv of [TWO_GOOGLE, "fail"]) {
      const calls: Call[] = [];
      const v = await loadInbox(client(cv, calls) as never, "AA", "all", null, { mailbox: OTHER });
      expect(calls.find((c) => c.fn === "inbox_messages")?.args).not.toHaveProperty("p_connection");
      expect(v.chosen).toBeUndefined();
      expect(JSON.stringify(v)).not.toContain(OTHER);
    }
  });

  it("an id that is a calendar-only connection is not a mailbox of the person's", async () => {
    const calls: Call[] = [];
    await loadInbox(client([...TWO_GOOGLE, { ...cov(OTHER, "cal@alpha.example.test"), stream: "calendar" }], calls) as never, "AA", "all", null, { mailbox: OTHER });
    expect(calls.find((c) => c.fn === "inbox_messages")?.args).not.toHaveProperty("p_connection");
  });

  it("inboxFor takes `mailbox` from the address only as a lone, well-formed id (lower-cased); repeated, malformed, or injected values are never passed on", async () => {
    expect(mailboxIdOf(C1.toUpperCase())).toBe(C1);
    for (const bad of [undefined, "", "x", `${C1}x`, ` ${C1}`, `${C1}\n`, ["a", "b"], 5, null, `${C1}' or true --`]) expect(mailboxIdOf(bad)).toBeUndefined();
    const seen: unknown[][] = [];
    const g = { requireLane: async () => ({ client: client(TWO_GOOGLE) as never }) };
    const load = (async (...a: unknown[]) => (seen.push(a), { filter: "all", rows: [], next: null })) as never;
    await inboxFor(g as never, "AA", { mailbox: [C1, C2] }, {}, load);
    await inboxFor(g as never, "AA", { mailbox: "nope" }, {}, load);
    await inboxFor(g as never, "AA", {}, {}, load);
    expect(seen.map((a) => a.length)).toEqual([4, 4, 4]); // exactly the old call
    await inboxFor(g as never, "AA", { mailbox: C1.toUpperCase() }, {}, load);
    expect(seen[3]?.[4]).toEqual({ mailbox: C1 });
  });

  it("mailboxesFor lists the caller's own mailboxes of one company by address, and nothing when Coverage fails", async () => {
    const g = (cv: unknown) => ({ requireLane: async () => ({ client: client(cv) as never }) });
    expect((await mailboxesFor(g([cov(C2, "b@x.example.test"), cov(C1, "a@x.example.test")]) as never, "AA"))?.map((m) => m.account)).toEqual(["a@x.example.test", "b@x.example.test"]);
    expect(await mailboxesFor(g("fail") as never, "AA")).toBeUndefined();
  });
});
