// T-396 (docs/specs/signal.md 9.1, 9.2, 11): the loaders behind the Signal Messages page, over a fake database that answers like row security does (each row belongs to ONE connection of ONE person in ONE
// company; a call sees only the caller's own rows). Synthetic data only (Alpha Co, example.test, made-up names). The real row security is proven in pgTAP 356; here the page's own rules are: the states, who sees what,
// untrusted text cleaned, no bridge call, no throw on an outage.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { bandsFor, pagesOf, readConversations, readMessages, signalGroupWith, signalPageWith, stampOf, type SignalTextsDeps } from "./signal-texts";
import type { SignalSettingsLite } from "./signal-connection";

const NOW = Date.parse("2026-12-09T15:00:00Z");
const U_OWNER = "u-owner";
const U_VIEWER = "u-viewer";
const U_ADMIN = "u-admin";
const C1 = "00000000-0000-4000-8000-000000039601";
const K1 = "00000000-0000-4000-8000-0000000396a1";
const K2 = "00000000-0000-4000-8000-0000000396a2";
const K3 = "00000000-0000-4000-8000-0000000396a3";
const K4 = "00000000-0000-4000-8000-0000000396a4";

type Conv = { id: string; lane: string; owner: string; kind: "direct" | "group"; title: string | null; last: string; read: string | null };
type Msg = { id: string; conv: string; self: boolean; name: string | null; at: string; kind: string; body: string | null; att?: number; edited?: string | null; exp?: string | null };
const world = {
  convs: [] as Conv[],
  msgs: [] as Msg[],
  conns: [] as { id: string; lane: string; owner: string; status: string; created: string }[],
  keeps: { AA: true, BB: true } as Record<string, boolean>,
  health: { AA: { reachable: true, checked_at: "2026-12-09T14:00:00Z", program_released_on: "2026-12-01", dropped_total: 0, last_error_code: null } } as Record<string, Record<string, unknown> | undefined>,
  calls: [] as string[],
  fail: false,
};
const reset = () => {
  world.convs = [
    { id: K1, lane: "AA", owner: U_OWNER, kind: "direct", title: "Direct Friend", last: "2026-12-09T14:50:00Z", read: "2026-12-09T10:00:00Z" },
    { id: K2, lane: "AA", owner: U_OWNER, kind: "group", title: "Team Chat", last: "2026-12-08T09:00:00Z", read: "2026-12-09T00:00:00Z" },
    { id: K3, lane: "AA", owner: U_VIEWER, kind: "direct", title: "Viewer Friend", last: "2026-12-09T14:55:00Z", read: null },
    { id: K4, lane: "BB", owner: "u-bb", kind: "direct", title: "Beta Friend", last: "2026-12-09T14:56:00Z", read: null },
  ];
  world.msgs = [
    { id: "m1", conv: K1, self: false, name: "Direct Friend", at: "2026-12-09T14:40:00Z", kind: "text", body: "CANARY-ONE hello" },
    { id: "m2", conv: K1, self: true, name: null, at: "2026-12-09T14:45:00Z", kind: "text", body: "CANARY-TWO reply", edited: "2026-12-09T14:46:00Z" },
    { id: "m3", conv: K1, self: false, name: "Direct Friend", at: "2026-12-09T14:50:00Z", kind: "view_once", body: "LEAK-VIEW-ONCE should never come back" },
    { id: "m4", conv: K2, self: false, name: "Group Member", at: "2026-12-08T09:00:00Z", kind: "text", body: "group hello" },
    { id: "m5", conv: K3, self: false, name: "Viewer Friend", at: "2026-12-09T14:55:00Z", kind: "text", body: "CANARY-VIEWER private" },
    { id: "m6", conv: K4, self: false, name: "Beta Friend", at: "2026-12-09T14:56:00Z", kind: "text", body: "CANARY-BB private" },
  ];
  world.conns = [
    { id: C1, lane: "AA", owner: U_OWNER, status: "active", created: "2026-12-01T12:00:00Z" },
    { id: "c2", lane: "AA", owner: U_VIEWER, status: "active", created: "2026-12-02T12:00:00Z" },
  ];
  world.keeps = { AA: true, BB: true };
  world.health = { AA: { reachable: true, checked_at: "2026-12-09T14:00:00Z", program_released_on: "2026-12-01", dropped_total: 0, last_error_code: null } };
  world.calls = [];
  world.fail = false;
};

/** A database that answers as the caller `user` (row security: own rows only, in the asked company). */
function clientFor(user: string, lanesOf: readonly string[]) {
  const answer = (data: unknown) => (world.fail ? { data: null, error: { code: "XX000", message: "CANARY-DB-MESSAGE" } } : { data, error: null });
  const core = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      world.calls.push(`rpc:${fn}`);
      const lane = String(args.p_lane);
      const mine = world.convs.filter((c) => c.owner === user && c.lane === lane && lanesOf.includes(lane));
      if (fn === "signal_conversation_list") {
        return Promise.resolve(
          answer(
            [...mine]
              .sort((a, b) => b.last.localeCompare(a.last))
              .map((c) => {
                const ms = world.msgs.filter((m) => m.conv === c.id).sort((a, b) => b.at.localeCompare(a.at));
                const p = ms[0];
                return {
                  id: c.id, connection_id: C1, kind: c.kind, title: c.title, last_message_at: c.last, read_through: c.read,
                  unread: ms.some((m) => !m.self && m.kind !== "deleted" && (c.read === null || m.at > c.read)),
                  preview_kind: p?.kind ?? null, preview_text: p?.kind === "text" ? (p.body ?? "").slice(0, 120) : null, preview_from_self: p?.self ?? null, preview_timed: p ? p.exp != null : null,
                };
              }),
          ),
        );
      }
      if (fn === "signal_message_page") {
        const ok = mine.some((c) => c.id === args.p_conversation);
        const lim = Number(args.p_limit);
        return Promise.resolve(
          answer(
            ok
              ? world.msgs
                  .filter((m) => m.conv === args.p_conversation)
                  .sort((a, b) => b.at.localeCompare(a.at))
                  .slice(0, lim)
                  .map((m) => ({ id: m.id, from_self: m.self, author_name: m.name, sent_at: m.at, body: m.body, kind: m.kind, attachment_count: m.att ?? 0, edited_at: m.edited ?? null, expires_at: m.exp ?? null, via: "phone" }))
              : [],
          ),
        );
      }
      if (fn === "signal_page_state") {
        const member = lanesOf.includes(lane);
        const owns = world.conns.some((c) => c.owner === user && c.lane === lane);
        const h = owns ? world.health[lane] : undefined;
        return Promise.resolve(answer(member ? [{ keeps_text: world.keeps[lane] ?? false, reachable: h?.reachable ?? null, checked_at: h?.checked_at ?? null, program_released_on: h?.program_released_on ?? null, dropped_total: h?.dropped_total ?? null, last_error_code: h?.last_error_code ?? null }] : []));
      }
      return Promise.resolve(answer([]));
    },
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (k: string, v: unknown) => ((filters[k] = v), q);
      q.not = () => q;
      q.order = () => q;
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        world.calls.push(`from:${table}`);
        const rows = world.conns.filter((c) => c.owner === user && c.lane === filters.lane_id && c.owner === filters.owner_user_id).map((c) => ({ id: c.id, status: c.status, created_at: c.created, features: { signal_read: true, signal_send: true } }));
        return Promise.resolve(answer(rows)).then(res, rej);
      };
      return q;
    },
  };
  return { schema: () => core };
}

const SETTINGS: SignalSettingsLite = { enabled: true, linkRoles: ["owner", "admin_technical", "viewer"], maxAccounts: 1, bridgeId: "alpha-bridge", bridgeUrl: "https://bridge.example.test", features: ["signal_read"], showInGroup: true };
function deps(user: string, over: { lanes?: string[]; settings?: SignalSettingsLite | null; linkAllowed?: boolean; settingsThrows?: boolean } = {}): SignalTextsDeps {
  const lanes = over.lanes ?? ["AA"];
  return {
    now: () => NOW,
    settings: async () => {
      if (over.settingsThrows) throw new Error("CANARY-SETTINGS-MESSAGE");
      return over.settings === undefined ? SETTINGS : over.settings;
    },
    guards: async () => ({
      requireLane: async (laneId: string) => {
        if (!lanes.includes(laneId)) throw new AuthError("forbidden");
        return { client: clientFor(user, lanes), session: { userId: user } } as never;
      },
      requireRole: async () => {
        if (over.linkAllowed === false) throw new AuthError("forbidden");
        return {} as never;
      },
    }),
  };
}

beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

describe("the states of the company page (spec 9.1)", () => {
  it("Signal not set up (no section): the placeholder state and no database read", async () => {
    const v = await signalPageWith("AA", {}, deps(U_OWNER, { settings: null }));
    expect(v.kind).toBe("not_set_up");
    expect(world.calls).toEqual([]);
  });

  it("a company the person is not a member of: the same silent state (nothing asked of the database)", async () => {
    expect((await signalPageWith("BB", {}, deps(U_OWNER))).kind).toBe("not_set_up");
    expect(world.calls).toEqual([]);
  });

  it("a missing session and a missing second factor are the lane check's own redirects, not a state", async () => {
    const d = deps(U_OWNER);
    const g = (await d.guards()) as unknown as { requireLane: () => Promise<unknown> };
    g.requireLane = async () => {
      throw new AuthError("mfa_required");
    };
    await expect(signalPageWith("AA", {}, { ...d, guards: async () => g as never })).rejects.toThrow();
  });

  it("not enabled: not set up for a person with no connection, paused for the owner of one", async () => {
    const off = { ...SETTINGS, enabled: false };
    expect((await signalPageWith("AA", {}, deps(U_ADMIN, { settings: off }))).kind).toBe("not_set_up");
    expect((await signalPageWith("AA", {}, deps(U_OWNER, { settings: off }))).kind).toBe("paused");
  });

  it("the policy does not keep text: the fixed state for everyone, even before linking, and no list", async () => {
    world.keeps.AA = false;
    for (const u of [U_OWNER, U_ADMIN]) expect((await signalPageWith("AA", {}, deps(u))).kind).toBe("not_kept");
  });

  it("set up and not linked: a person of a link role is offered Settings; another role is told it is not available", async () => {
    expect((await signalPageWith("AA", {}, deps(U_ADMIN))).kind).toBe("not_linked");
    expect((await signalPageWith("AA", {}, deps(U_ADMIN, { linkAllowed: false }))).kind).toBe("cannot_link");
  });

  it("linked, with conversations: newest first, own rows only, the date of linking", async () => {
    const v = await signalPageWith("AA", {}, deps(U_OWNER));
    if (v.kind !== "linked") throw new Error(v.kind);
    expect(v.conversations.map((c) => c.title)).toEqual(["Direct Friend", "Team Chat"]);
    expect(v.linkedAt).toBe("2026-12-01T12:00:00.000Z");
    expect(v.open).toBeNull();
    expect(v.bands).toEqual([]);
    expect(JSON.stringify(v)).not.toContain("CANARY-VIEWER");
    expect(JSON.stringify(v)).not.toContain("CANARY-BB");
  });

  it("T-398: each conversation row names the connection that holds it, and the view carries what the composer's gates need (the person's connections with their send grant, the company's send feature, the reading, the policy flag)", async () => {
    const v = await signalPageWith("AA", {}, { ...deps(U_OWNER), settings: async () => ({ ...SETTINGS, features: ["read", "send"] }) });
    if (v.kind !== "linked") throw new Error(v.kind);
    expect(v.conversations.every((c) => /^[0-9a-f-]{36}$/.test(c.connectionId))).toBe(true);
    expect(v.send.laneSendFeature).toBe(true);
    expect(v.send.keepsText).toBe(true);
    expect(v.send.connections.length).toBeGreaterThan(0);
    expect(v.send.connections.every((c) => c.sendGranted && v.conversations.some((r) => r.connectionId === c.id))).toBe(true);
    const off = await signalPageWith("AA", {}, deps(U_OWNER)); // SETTINGS lists only "signal_read": no send feature
    if (off.kind !== "linked") throw new Error(off.kind);
    expect(off.send.laneSendFeature).toBe(false);
    expect(JSON.stringify(v.send)).not.toMatch(/CANARY|example\.test|@/); // no name, no address, no text in what the gates read
  });

  it("linked with no conversation yet: an empty list (the page says 'Messages appear here from the day you linked')", async () => {
    world.convs = [];
    const v = await signalPageWith("AA", {}, deps(U_OWNER));
    expect(v).toMatchObject({ kind: "linked", conversations: [] });
  });

  it("a conversation is opened by its id from the address; 50 messages per page and 'Load earlier' pages", async () => {
    const v = await signalPageWith("AA", { conv: K1 }, deps(U_OWNER));
    if (v.kind !== "linked") throw new Error(v.kind);
    expect(v.open?.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]); // oldest first
    expect(v.open?.more).toBe(false);
    expect(v.open?.group).toBe(false);
    world.msgs = Array.from({ length: 120 }, (_, i) => ({ id: `x${String(i).padStart(3, "0")}`, conv: K1, self: false, name: "Direct Friend", at: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 60_000).toISOString(), kind: "text", body: `msg ${i}` }));
    const p1 = await signalPageWith("AA", { conv: K1 }, deps(U_OWNER));
    const p2 = await signalPageWith("AA", { conv: K1, pages: "2" }, deps(U_OWNER));
    const p3 = await signalPageWith("AA", { conv: K1, pages: "3" }, deps(U_OWNER));
    if (p1.kind !== "linked" || p2.kind !== "linked" || p3.kind !== "linked") throw new Error("not linked");
    expect([p1.open?.messages.length, p1.open?.more]).toEqual([50, true]);
    expect([p2.open?.messages.length, p2.open?.more]).toEqual([100, true]);
    expect([p3.open?.messages.length, p3.open?.more]).toEqual([120, false]);
    expect(p1.open?.messages.at(-1)?.id).toBe("x119"); // the newest at the bottom
  });

  it("a conversation of another person, of another company, or an unknown id opens nothing (the same 'missing' answer), and no content", async () => {
    for (const conv of [K3, K4, "00000000-0000-4000-8000-0000000396ff", "not-a-uuid"]) {
      const v = await signalPageWith("AA", { conv }, deps(U_OWNER));
      if (v.kind !== "linked") throw new Error(v.kind);
      expect(v.open, conv).toBeNull();
      expect(JSON.stringify(v)).not.toMatch(/CANARY-(VIEWER|BB)/);
    }
    const v = await signalPageWith("AA", { conv: K3 }, deps(U_OWNER));
    expect(v).toMatchObject({ missing: true });
    expect(await signalPageWith("AA", { conv: "not-a-uuid" }, deps(U_OWNER))).toMatchObject({ missing: false });
  });

  it("pages is 1 to 20; anything else is 1", () => {
    expect([pagesOf("2"), pagesOf("20"), pagesOf("21"), pagesOf("0"), pagesOf("abc"), pagesOf(undefined), pagesOf(["3"]), pagesOf("-1"), pagesOf("1e3")]).toEqual([2, 20, 1, 1, 1, 1, 3, 1, 1]);
  });
});

describe("who sees whose conversations (row security, as the page uses it)", () => {
  it("the owner of the company, an admin_technical and another member see none of the person's conversations, even when they ask for them by id", async () => {
    for (const u of [U_ADMIN, "u-company-owner"]) {
      const v = await signalPageWith("AA", { conv: K1 }, deps(u));
      expect(v.kind, u).toBe("not_linked");
      expect(JSON.stringify(v)).not.toContain("CANARY");
    }
    const viewer = await signalPageWith("AA", { conv: K1 }, deps(U_VIEWER));
    if (viewer.kind !== "linked") throw new Error(viewer.kind);
    expect(viewer.conversations.map((c) => c.title)).toEqual(["Viewer Friend"]);
    expect(viewer.open).toBeNull();
    expect(JSON.stringify(viewer)).not.toContain("CANARY-ONE");
  });

  it("the readers answer only for the asked company", async () => {
    const c = clientFor(U_OWNER, ["AA", "BB"]) as never;
    expect(await readConversations(c, "BB", NOW)).toEqual([]);
    expect((await readConversations(c, "AA", NOW)).length).toBe(2);
    expect((await readMessages(c, "BB", K1, 50)).messages).toEqual([]);
  });
});

describe("the bridge's state: quiet lines above the list, the kept messages stay readable", () => {
  const conn = (status: "active" | "degraded" | "reconnect_required") => [{ id: C1, status, linkedAt: null, sendGranted: false }];
  const reading = (over: Partial<{ reachable: boolean; programReleasedOn: string | null; droppedTotal: number }> = {}) => ({ reachable: true, checkedAt: null, programReleasedOn: "2026-12-01", droppedTotal: 0, ...over });

  it("each band comes from a fixed rule", () => {
    expect(bandsFor(conn("active"), reading(), NOW)).toEqual([]);
    expect(bandsFor(conn("active"), reading({ reachable: false }), NOW)).toEqual([{ kind: "unreachable" }]);
    expect(bandsFor(conn("active"), reading({ programReleasedOn: "2026-09-01" }), NOW)).toEqual([{ kind: "too_old" }]);
    expect(bandsFor(conn("active"), reading({ programReleasedOn: "2026-09-10" }), NOW)).toEqual([]); // 90 days exactly is not older than 90
    expect(bandsFor(conn("degraded"), reading(), NOW)).toEqual([{ kind: "attention" }]);
    expect(bandsFor(conn("reconnect_required"), reading(), NOW)).toEqual([{ kind: "unlinked" }]);
    expect(bandsFor(conn("active"), reading({ droppedTotal: 4 }), NOW)).toEqual([{ kind: "dropped", count: 4 }]);
    expect(bandsFor(conn("active"), null, NOW)).toEqual([]);
    expect(bandsFor(conn("degraded"), null, NOW)).toEqual([{ kind: "attention" }]);
    expect(bandsFor(conn("reconnect_required"), reading({ reachable: false, droppedTotal: 2 }), NOW).map((b) => b.kind)).toEqual(["unlinked", "unreachable", "dropped"]);
  });

  it("the page shows the band and still lists the kept conversations", async () => {
    world.health.AA = { reachable: false, checked_at: null, program_released_on: "2026-12-01", dropped_total: 3, last_error_code: "unreachable" };
    const v = await signalPageWith("AA", {}, deps(U_OWNER));
    if (v.kind !== "linked") throw new Error(v.kind);
    expect(v.bands).toEqual([{ kind: "unreachable" }, { kind: "dropped", count: 3 }]);
    expect(v.conversations.length).toBe(2);
  });

  it("another person's bridge reading is not shown to someone without a connection", async () => {
    world.health.AA = { reachable: false, checked_at: null, program_released_on: null, dropped_total: 9, last_error_code: "unreachable" };
    const v = await signalPageWith("AA", {}, deps(U_ADMIN));
    expect(v.kind).toBe("not_linked");
  });

  it("an unlinked connection: the band, the conversations stay", async () => {
    world.conns[0] = { ...(world.conns[0] as (typeof world.conns)[number]), status: "reconnect_required" };
    const v = await signalPageWith("AA", {}, deps(U_OWNER));
    if (v.kind !== "linked") throw new Error(v.kind);
    expect(v.bands).toEqual([{ kind: "unlinked" }]);
    expect(v.conversations.length).toBe(2);
  });
});

describe("untrusted text and kinds", () => {
  it("control and bidirectional characters, null bytes are removed from names, titles, previews and text; the body of a view-once message never comes back even if a database returned one", async () => {
    world.convs[0] = { ...(world.convs[0] as Conv), title: "Eve‮gnp.exe\u0000⁦x" };
    world.msgs = [
      { id: "h1", conv: K1, self: false, name: "Mal‮lory‏", at: "2026-12-09T14:40:00Z", kind: "text", body: "a\u0000b‮c⁧d <script>x</script>" },
      { id: "h2", conv: K1, self: false, name: null, at: "2026-12-09T14:41:00Z", kind: "view_once", body: "LEAK" },
      { id: "h3", conv: K1, self: false, name: null, at: "2026-12-09T14:42:00Z", kind: "deleted", body: "LEAK2" },
    ];
    const v = await signalPageWith("AA", { conv: K1 }, deps(U_OWNER));
    if (v.kind !== "linked") throw new Error(v.kind);
    expect(v.conversations[0]?.title).toBe("Evegnp.exex");
    expect(v.open?.messages[0]).toMatchObject({ sender: "Mallory", body: "abcd <script>x</script>" });
    const all = JSON.stringify(v);
    expect(all).not.toContain("LEAK");
    expect(v.open?.messages.slice(1).map((m) => m.body)).toEqual([null, null]);
    // the list's preview of a view-once message is a fixed line
    expect(v.conversations[0]?.preview).toBe("This message was deleted");
  });

  it("a preview is one line of at most 120 characters", async () => {
    world.msgs = [{ id: "p1", conv: K1, self: false, name: null, at: "2026-12-09T14:40:00Z", kind: "text", body: `first line\nsecond ${"x".repeat(300)}` }];
    const v = await signalPageWith("AA", {}, deps(U_OWNER));
    if (v.kind !== "linked") throw new Error(v.kind);
    const p = v.conversations[0]?.preview ?? "";
    expect(p.length).toBeLessThanOrEqual(120);
    expect(p).not.toContain("\n");
  });
});

describe("outages never look like an empty list, and never leak", () => {
  it("a database error is 'unavailable'; the log line holds a class name only", async () => {
    world.fail = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const v = await signalPageWith("AA", {}, deps(U_OWNER));
    expect(v.kind).toBe("unavailable");
    expect(JSON.stringify(err.mock.calls)).not.toContain("CANARY");
  });

  it("an unreadable settings section is 'unavailable', never a guess", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await signalPageWith("AA", {}, deps(U_OWNER, { settingsThrows: true }))).kind).toBe("unavailable");
  });
});

describe("the stamp the updates route compares", () => {
  it("changes with a new message, an edit, a read marker and a delete; not otherwise", async () => {
    const stamp = async () => {
      const v = await signalPageWith("AA", { conv: K1 }, deps(U_OWNER));
      if (v.kind !== "linked") throw new Error(v.kind);
      return v.stamp;
    };
    const a = await stamp();
    expect(await stamp()).toBe(a);
    world.msgs.push({ id: "m9", conv: K1, self: false, name: null, at: "2026-12-09T14:59:00Z", kind: "text", body: "new" });
    const b = await stamp();
    expect(b).not.toBe(a);
    (world.msgs.find((m) => m.id === "m9") as Msg).body = "new edited";
    const c = await stamp();
    expect(c).not.toBe(b);
    (world.msgs.find((m) => m.id === "m9") as Msg).kind = "deleted";
    expect(await stamp()).not.toBe(c);
    expect(stampOf([], [])).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe("the group page's read (spec 9.2)", () => {
  it("lists the person's own conversations; silent for a company without Signal, not shown in the group, or whose policy keeps no text", async () => {
    const r = await signalGroupWith("AA", deps(U_OWNER));
    expect(r?.rows.map((x) => x.title)).toEqual(["Direct Friend", "Team Chat"]);
    expect(r?.unreachable).toBe(false);
    expect(await signalGroupWith("AA", deps(U_OWNER, { settings: null }))).toBeNull();
    expect(await signalGroupWith("AA", deps(U_OWNER, { settings: { ...SETTINGS, enabled: false } }))).toBeNull();
    expect(await signalGroupWith("AA", deps(U_OWNER, { settings: { ...SETTINGS, showInGroup: false } }))).toBeNull();
    world.keeps.AA = false;
    expect(await signalGroupWith("AA", deps(U_OWNER))).toBeNull();
  });

  it("the person with no connection of their own is silent; another member's rows are never listed", async () => {
    expect(await signalGroupWith("AA", deps(U_ADMIN))).toBeNull();
    const v = await signalGroupWith("AA", deps(U_VIEWER));
    expect(v?.rows.map((x) => x.title)).toEqual(["Viewer Friend"]);
  });

  it("an unreachable bridge is one flag, the kept conversations are still listed", async () => {
    world.health.AA = { reachable: false, checked_at: null, program_released_on: null, dropped_total: 0, last_error_code: "unreachable" };
    const r = await signalGroupWith("AA", deps(U_OWNER));
    expect(r?.unreachable).toBe(true);
    expect(r?.rows.length).toBe(2);
  });

  it("the settings of the company are read first, so a company without Signal costs no database read", async () => {
    await signalGroupWith("AA", deps(U_OWNER, { settings: null }));
    expect(world.calls).toEqual([]);
  });
});

describe("the page never calls the bridge to read (rule: database only)", () => {
  const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
  const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("the loaders, the routes and every component import no connector, no bridge client and no fetch of their own", () => {
    for (const f of ["signal-texts.ts", "signal-texts-api.ts", "signal-texts-text.ts", "signal-texts-real.ts", "signal-settings-read.ts"]) {
      const s = code(read(f));
      expect(s, f).not.toMatch(/@nichols\/connectors|signal-wiring|signal-bridge-api|signal-link-api|\bfetch\(/);
    }
    for (const f of ["../components/signal/signal-messages-page.tsx", "../components/signal/signal-conversation.tsx", "../components/signal/signal-conversation-list.tsx", "../components/group-signal-page.tsx"]) {
      expect(code(read(f)), f).not.toMatch(/@nichols\/connectors|signal-wiring|signal-bridge-api|signal-link-api|\bfetch\(/);
    }
  });

  it("the page's settings come from the company's own configuration row through the person's session (the module gate's read), never from a connector or a job client", () => {
    const real = code(read("signal-texts-real.ts"));
    expect(real).toContain("readSignalSettings");
    expect(real).not.toMatch(/checkSignalBridge|startSignalLink|pollSignalLink|disconnectSignal|createSignalSecrets|getSignalClient|contacts|unlinkLocal|signal-wiring/);
    const settings = code(read("signal-settings-read.ts"));
    expect(settings).toContain("laneConfigRow");
    expect(settings).not.toMatch(/getLaneJobClient|getLaneClient|service_role/);
  });

  it("the client parts call only the portal's own two routes", () => {
    const s = code(read("../components/signal/signal-live.tsx"));
    expect((s.match(/\bfetch\(/g) ?? []).length).toBe(2);
    const paths = [...s.matchAll(/\/api\/lanes\/\$\{encodeURIComponent\(laneId\)\}\/texts\/(\w+)/g)].map((m) => m[1]);
    expect(paths.sort()).toEqual(["read", "updates"]);
    expect((s.match(/\/api\//g) ?? []).length).toBe(2);
    expect(s).not.toMatch(/https?:\/\//);
  });
});

describe("the page's reads fit the levels rule (one company check, the settings, then every read of the page together)", () => {
  it("lane check -> settings -> the five reads start together: three levels, never more", async () => {
    const order: { name: string; level: number }[] = [];
    let done = 0;
    const hit = async (name: string) => {
      const level = done + 1;
      order.push({ name, level });
      await new Promise((r) => setTimeout(r, 15));
      done = Math.max(done, level);
    };
    const base = deps(U_OWNER);
    const slow: SignalTextsDeps = {
      now: () => NOW,
      settings: async () => (await hit("settings"), SETTINGS),
      guards: async () => ({
        requireLane: async (l: string) => {
          await hit("lane.check");
          const g = (await base.guards()) as unknown as { requireLane: (l: string) => Promise<{ client: { schema: () => { rpc: (f: string, a: Record<string, unknown>) => unknown; from: (t: string) => unknown } }; session: unknown }> };
          const ctx = await g.requireLane(l);
          const core = ctx.client.schema();
          // a read is recorded when it STARTS (the level is the number of finished reads before it), and answers a little later
          return { session: ctx.session, client: { schema: () => ({ rpc: (f: string, a: Record<string, unknown>) => { const p = hit(`rpc:${f}`); return { then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => p.then(() => res(core.rpc(f, a)), rej) }; }, from: (t: string) => { void hit(`from:${t}`); return core.from(t); } }) } } as never;
        },
        requireRole: async () => (await hit("role"), {} as never),
      }),
    };
    const v = await signalPageWith("AA", { conv: K1 }, slow);
    expect(v.kind).toBe("linked");
    expect(Math.max(...order.map((o) => o.level))).toBeLessThanOrEqual(3);
    expect(order.filter((o) => o.level === 1).map((o) => o.name)).toEqual(["lane.check"]);
    expect(order.filter((o) => o.level === 2).map((o) => o.name)).toEqual(["settings"]);
    expect(order.filter((o) => o.level === 3).map((o) => o.name).sort()).toEqual(["from:connections", "role", "rpc:signal_conversation_list", "rpc:signal_message_page", "rpc:signal_page_state"]);
  });
});

describe("T-402: show_in_company", () => {
  it("false: the company's own page is the fixed 'group only' state and reads nothing more; the group pane's surface and the group list are not affected", async () => {
    const off = { ...SETTINGS, showInCompany: false };
    const company = await signalPageWith("AA", { conv: K1 }, deps(U_OWNER, { settings: off }));
    expect(company.kind).toBe("group_only");
    expect(world.calls).toEqual([]); // no conversation, no message, no connection was read
    const group = await signalPageWith("AA", { conv: K1 }, deps(U_OWNER, { settings: off }), "group");
    expect(group.kind).toBe("linked");
    expect((await signalGroupWith("AA", deps(U_OWNER, { settings: off })))?.rows.length).toBeGreaterThan(0);
  });
  it("absent or true: no change for the company page", async () => {
    expect((await signalPageWith("AA", {}, deps(U_OWNER))).kind).toBe("linked");
    expect((await signalPageWith("AA", {}, deps(U_OWNER, { settings: { ...SETTINGS, showInCompany: true } }))).kind).toBe("linked");
  });
  it("a paused company (enabled false) keeps its own state", async () => {
    expect((await signalPageWith("AA", {}, deps(U_OWNER, { settings: { ...SETTINGS, enabled: false, showInCompany: false } }))).kind).toBe("paused");
  });
});
