// @vitest-environment jsdom
// T-327 and T-328 (app part): the group Inbox names each row's mailbox, says how the screen is made up, and can show one company or one mailbox. REAL loaders (`inboxFor`, `mailboxesFor`), the real
// reader and the real page; only the database is faked, with a client that answers like core.inbox_messages (incl. `p_connection`) and core.briefing_coverage (the caller's own mailboxes). Synthetic data only.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { GroupInboxBody } from "./group-inbox-page";
import { readInboxWith, type GroupDeps, type GroupMember } from "@/lib/group-home";
import { inboxFor, mailboxesFor } from "@/lib/inbox";

vi.mock("next/link", () => ({ default: ({ href, children, prefetch, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => <a href={href} data-prefetch={String(prefetch)} {...rest}>{children}</a> }));
afterEach(cleanup);

const NOW = new Date("2026-11-12T15:00:00.000Z");
const ALPHA: GroupMember = { laneId: "AA", name: "Alpha Co" };
const BETA: GroupMember = { laneId: "BB", name: "Beta Co" };
const A1 = "00000000-0000-4000-8000-0000000a0001";
const A2 = "00000000-0000-4000-8000-0000000a0002";
const B1 = "00000000-0000-4000-8000-0000000b0001";
const FOREIGN = "00000000-0000-4000-8000-0000000f0001"; // somebody else's mailbox: Coverage never lists it for this person

type Box = { id: string; account: string; provider?: string };
type Msg = { id: string; minute: number; conn: string };
const at = (m: number) => new Date(Date.UTC(2026, 10, 12, 0, 0, 0) + m * 60_000).toISOString();

type World = { boxes: Record<string, Box[]>; mail: Record<string, Msg[]>; hidden?: string[]; coverageFails?: string[]; requireFails?: string[] };
function world(w: World) {
  const rpc: { lane: string; fn: string; args: Record<string, unknown> }[] = [];
  const clientOf = (lane: string) => ({
    schema: () => ({
      rpc: (fn: string, args: Record<string, unknown>) => {
        rpc.push({ lane, fn, args });
        if (fn === "briefing_coverage") {
          if (w.coverageFails?.includes(lane)) return Promise.resolve({ data: null, error: { message: "x" } });
          return Promise.resolve({ data: (w.boxes[lane] ?? []).map((b) => ({ stream: "mail", account: b.account, connection_id: b.id, provider: b.provider ?? "google", status: "active", configured: true, last_sync_at: at(1), error_kind: null })), error: null });
        }
        const only = typeof args.p_connection === "string" ? args.p_connection : null;
        const rows = [...(w.mail[lane] ?? [])]
          .filter((m) => only === null || m.conn === only)
          .sort((a, b) => b.minute - a.minute)
          .map((m) => ({ message_id: m.id, connection_id: m.conn, thread_id: `t-${m.id}`, from_name: `Sender ${m.id}`, from_address: `${m.id}@example.test`, subject: `Subject ${m.id}`, received_at: at(m.minute), is_read: true, is_important: false, is_starred: false, has_attachments: false, source_url: null }));
        return Promise.resolve({ data: rows, error: null });
      },
    }),
  });
  const guards = { requireLane: async (lane: string) => { if (w.requireFails?.includes(lane)) throw new Error("down"); return { client: clientOf(lane) }; } };
  const gate = (lane: string) => ({ limited: false, visible: (m: string) => !(m === "comms" && w.hidden?.includes(lane)), newsShown: true });
  const deps = {
    guards: async () => guards,
    laneGate: async (lane: string) => gate(lane),
    inboxFor,
    mailboxesFor,
    waitingFor: async () => ({ rows: [], freshHours: 24 }),
  } as unknown as GroupDeps;
  return { deps, rpc, inboxReads: (lane?: string) => rpc.filter((c) => c.fn === "inbox_messages" && (lane === undefined || c.lane === lane)) };
}

const TWO_COMPANIES: World = {
  boxes: { AA: [{ id: A1, account: "one@alpha.example.test" }, { id: A2, account: "two@alpha.example.test" }], BB: [{ id: B1, account: "me@beta.example.test" }] },
  mail: {
    AA: [{ id: "a-1", minute: 100, conn: A1 }, { id: "a-2", minute: 90, conn: A1 }, { id: "a-3", minute: 80, conn: A1 }],
    BB: [{ id: "b-1", minute: 95, conn: B1 }],
  },
};

async function draw(w: ReturnType<typeof world>, query: Record<string, string | string[]>, members: GroupMember[] = [ALPHA, BETA]) {
  const read = readInboxWith({ members }, query, w.deps, NOW);
  render(await GroupInboxBody({ read }));
  return read;
}
const hrefs = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
const rowIds = () => screen.queryAllByTestId("group-inbox-list").flatMap((l) => [...l.querySelectorAll("li a:first-child")].map((a) => ((a.getAttribute("href") ?? "").split("?")[0] ?? "").split("/").pop() ?? ""));
const makeup = () => screen.queryByTestId("group-inbox-makeup")?.textContent ?? null;
/** The sum of the numbers the line states per mailbox ("... 3, ... none on this screen" counts 0; "N from a mailbox that is no longer connected" counts N). */
const lineSum = () => {
  const parts = (makeup() ?? "").split(/mailboxes: /)[1]?.split(", ") ?? [];
  return parts.reduce((n, p) => n + (/none on this screen$/.test(p) ? 0 : Number(/(\d+)(?: from a mailbox that is no longer connected)?$/.exec(p)?.[1] ?? Number.NaN)), 0);
};

describe("T-327: every row names its mailbox; one line says how the screen is made up", () => {
  it("two Google mailboxes of one company and one of another: each row names its address, and the line counts the rows drawn", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, {});
    expect(rowIds()).toEqual(["a-1", "b-1", "a-2", "a-3"]);
    expect(screen.getAllByTestId("inbox-source-label").map((e) => e.textContent)).toEqual(["Gmail · one@alpha.example.test", "Gmail · me@beta.example.test", "Gmail · one@alpha.example.test", "Gmail · one@alpha.example.test"]);
    expect(makeup()).toBe("The 4 newest across 3 mailboxes: one@alpha.example.test (Alpha Co) 3, me@beta.example.test (Beta Co) 1, two@alpha.example.test (Alpha Co) none on this screen");
    // the numbers in the line are the rows drawn: sum the counts the line itself states
    expect(lineSum()).toBe(rowIds().length);
  });

  it("one mailbox in total: no label and no line (as before)", async () => {
    const w = world({ boxes: { AA: [{ id: A1, account: "one@alpha.example.test" }], BB: [] }, mail: { AA: [{ id: "a-1", minute: 100, conn: A1 }], BB: [] } });
    await draw(w, {});
    expect(rowIds()).toEqual(["a-1"]);
    expect(screen.queryAllByTestId("inbox-source")).toHaveLength(0);
    expect(makeup()).toBeNull();
  });

  it("a failed Coverage read leaves the rows drawn, unlabelled, with no line and no chip of that company's mailboxes", async () => {
    const w = world({ ...TWO_COMPANIES, coverageFails: ["AA", "BB"] });
    await draw(w, {});
    expect(rowIds()).toHaveLength(4);
    expect(screen.queryAllByTestId("inbox-source")).toHaveLength(0);
    expect(makeup()).toBeNull();
    expect(screen.queryAllByTestId("group-inbox-mailbox-chip")).toHaveLength(0);
  });

  it("'Still waiting' has no line", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, { view: "waiting" });
    expect(makeup()).toBeNull();
    expect(screen.queryByTestId("group-inbox-company-chips")).toBeNull();
  });

  it("a company that hides Mail or whose person has no mail view: no chip, no mailbox name, no count, no read (13.2)", async () => {
    const w = world({ ...TWO_COMPANIES, hidden: ["BB"] });
    await draw(w, {});
    // (a company that hides Mail still has its first read started beside its module gate, as every company page does since T-276; the answer is dropped and nothing of it is drawn)
    expect(document.body.textContent).not.toMatch(/Beta Co|beta\.example|b-1/);
    expect(hrefs().filter((h) => /BB/.test(h))).toEqual([]);
    expect(makeup()).toBe("The 3 newest across 2 mailboxes: one@alpha.example.test (Alpha Co) 3, two@alpha.example.test (Alpha Co) none on this screen");
  });

  it("a company the person lacks (not a member of the group): no read, no chip, no name, no count, and asking for it by code changes nothing", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, { company: "BB" }, [ALPHA]);
    expect(w.rpc.filter((c) => c.lane === "BB")).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Beta Co|beta\.example|b-1/);
    expect(hrefs().filter((h) => /BB/.test(h.split("?")[0] ?? "") || /company=BB/.test(h))).toEqual([]);
    expect(rowIds()).toEqual(["a-1", "a-2", "a-3"]);
  });

  it("a role with no mail view in one company (its list and Coverage answer nothing): that company has no chip, no name and no count", async () => {
    const w = world({ boxes: { AA: TWO_COMPANIES.boxes.AA as Box[], BB: [] }, mail: { AA: TWO_COMPANIES.mail.AA as Msg[], BB: [] } });
    await draw(w, {});
    expect(screen.queryByTestId("group-inbox-company-chips")).toBeNull(); // one company only: nothing to choose
    expect(document.body.textContent).not.toContain("Beta Co");
    expect(makeup()).toContain("The 3 newest across 2 mailboxes");
    expect(makeup()).not.toContain("Beta");
  });
});

describe("T-327: company chips", () => {
  it("All, then each company the person sees mail in; choosing one reads only that company's list (the other's list is never asked)", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, { company: "BB" });
    const chips = screen.getByTestId("group-inbox-company-chips");
    // T-364: the group page's filters are the same joined control as Mail's (as wide as its entries, never stretched)
    expect(chips.getAttribute("data-variant")).toBe("strip");
    expect(chips.className).toContain("w-fit");
    expect(screen.getByRole("navigation", { name: "Filter mail" }).getAttribute("data-variant")).toBe("strip");
    expect(within(chips).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href"), l.getAttribute("aria-current")])).toEqual([
      ["All", "/group/inbox", null],
      ["Alpha Co", "/group/inbox?company=AA", null],
      ["Beta Co", "/group/inbox?company=BB", "page"],
    ]);
    expect(rowIds()).toEqual(["b-1"]);
    expect(w.inboxReads("AA")).toHaveLength(0);
    expect(w.inboxReads("BB")).toHaveLength(1);
    // the other company's chip still comes from its own mailbox list (Coverage), not from a list read
    expect(w.rpc.filter((c) => c.lane === "AA").map((c) => c.fn)).toEqual(["briefing_coverage"]);
  });

  it("the choice survives the filter tabs and 'Older messages'", async () => {
    const many: Msg[] = Array.from({ length: 60 }, (_, i) => ({ id: `a-${String(i).padStart(2, "0")}`, minute: 500 - i, conn: i % 2 ? A1 : A2 }));
    const w = world({ ...TWO_COMPANIES, mail: { AA: many, BB: TWO_COMPANIES.mail.BB as Msg[] } });
    await draw(w, { company: "AA", filter: "important" });
    const tabs = within(screen.getByRole("navigation", { name: "Filter mail" })).getAllByRole("link").map((l) => l.getAttribute("href"));
    expect(tabs).toEqual(["/group/inbox?company=AA", "/group/inbox?filter=unread&company=AA", "/group/inbox?filter=important&company=AA", "/group/inbox?view=waiting"]);
    cleanup();
    const w2 = world({ ...TWO_COMPANIES, mail: { AA: many, BB: TWO_COMPANIES.mail.BB as Msg[] } });
    await draw(w2, { company: "AA" });
    const older = screen.getByTestId("group-inbox-older").getAttribute("href") ?? "";
    const q = new URL(older, "http://x.test").searchParams;
    expect(q.get("company")).toBe("AA");
    expect([...q.keys()].sort()).toEqual(["c.AA", "company"]); // the chosen company's own cursor, no other company's
    expect(w2.inboxReads("BB")).toHaveLength(0);
  });

  it("an address value that is not a member, is in lower case, is repeated, or is a company that hides Mail means All and is echoed nowhere", async () => {
    for (const bad of ["CC", "aa", "group", "AA,BB", "../x", ["AA", "BB"], "", "AA\u0000"]) {
      cleanup();
      const w = world(TWO_COMPANIES);
      await draw(w, { company: bad as string });
      expect(w.inboxReads("AA"), String(bad)).toHaveLength(1);
      expect(w.inboxReads("BB"), String(bad)).toHaveLength(1);
      expect(hrefs().some((h) => h.includes("company=") && !/^\/group\/inbox\?(?:filter=\w+&)?company=(?:AA|BB)(?:&mailbox=[0-9a-f-]{36})?$/.test(h)), String(bad)).toBe(false);
      const current = screen.getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page" && /^(All)$/.test(l.textContent ?? ""));
      expect(current.length, String(bad)).toBeGreaterThan(0);
      expect(document.body.innerHTML, String(bad)).not.toContain("../x");
    }
    // a member that hides Mail: the choice is dropped, every other company is read, and the hidden company is never named
    cleanup();
    const w = world({ ...TWO_COMPANIES, hidden: ["BB"] });
    await draw(w, { company: "BB" });
    expect(rowIds()).toEqual(["a-1", "a-2", "a-3"]);
    expect(w.inboxReads("AA")).toHaveLength(1);
    expect(hrefs().filter((h) => h.includes("BB"))).toEqual([]);
    expect(document.body.textContent).not.toContain("Beta Co");
  });
});

describe("T-328: mailbox chips", () => {
  it("a company with two or more mailboxes gets chips beside its chip; a chosen mailbox narrows the list call to exactly that id and implies its company", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, { company: "AA", mailbox: A2 });
    expect(w.inboxReads("AA")).toHaveLength(1);
    expect(w.inboxReads("AA")[0]?.args.p_connection).toBe(A2);
    expect(w.inboxReads("BB")).toHaveLength(0);
    // Coverage answered BEFORE the list call carried the id
    expect(w.rpc.filter((c) => c.lane === "AA").map((c) => c.fn)).toEqual(["briefing_coverage", "inbox_messages"]);
    const chips = screen.getByTestId("group-inbox-mailbox-chips");
    expect(within(chips).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href"), l.getAttribute("aria-current")])).toEqual([
      ["All", "/group/inbox?company=AA", null],
      ["one@alpha.example.test", `/group/inbox?company=AA&mailbox=${A1}`, null],
      ["two@alpha.example.test", `/group/inbox?company=AA&mailbox=${A2}`, "page"],
    ]);
    expect(rowIds()).toEqual([]); // two@ has no mail in this fixture; the chips and the empty state remain
  });

  it("a mailbox of the other company, a stranger's, a malformed, a repeated and a mailbox with no company: no p_connection, all mailboxes, nothing echoed", async () => {
    const cases: Record<string, string | string[]>[] = [
      { company: "AA", mailbox: B1 }, // another company's mailbox
      { company: "AA", mailbox: FOREIGN }, // not the caller's
      { company: "AA", mailbox: "not-a-uuid" },
      { company: "AA", mailbox: `${A1}' or 1=1` },
      { company: "AA", mailbox: [A1, A2] }, // repeated
      { mailbox: A1 }, // no company: a mailbox choice implies its company, never the other way
    ];
    for (const q of cases) {
      cleanup();
      const w = world(TWO_COMPANIES);
      await draw(w, q);
      expect(w.inboxReads().every((c) => !("p_connection" in c.args)), JSON.stringify(q)).toBe(true);
      expect(hrefs().filter((h) => /mailbox=/.test(h) && !h.includes(`mailbox=${A1}`) && !h.includes(`mailbox=${A2}`) && !h.includes(`mailbox=${B1}`)), JSON.stringify(q)).toEqual([]);
      expect(document.body.innerHTML, JSON.stringify(q)).not.toMatch(/not-a-uuid|or 1=1|0000000f0001/);
      expect(screen.getAllByTestId("group-inbox-mailbox-chip").every((l) => l.getAttribute("aria-current") === null), JSON.stringify(q)).toBe(true);
    }
  });

  it("paging and the filter tabs keep the chosen mailbox, and paging stays inside it", async () => {
    const many: Msg[] = Array.from({ length: 130 }, (_, i) => ({ id: `a-${String(i).padStart(3, "0")}`, minute: 500 - i, conn: i % 3 === 0 ? A2 : A1 }));
    const w = world({ ...TWO_COMPANIES, mail: { AA: many, BB: [] } });
    await draw(w, { company: "AA", mailbox: A1 });
    expect(w.inboxReads("AA")[0]?.args.p_connection).toBe(A1);
    const tabs = within(screen.getByRole("navigation", { name: "Filter mail" })).getAllByRole("link").map((l) => l.getAttribute("href"));
    expect(tabs[1]).toBe(`/group/inbox?filter=unread&company=AA&mailbox=${A1}`);
    const q = new URL(screen.getByTestId("group-inbox-older").getAttribute("href") ?? "", "http://x.test").searchParams;
    expect([q.get("company"), q.get("mailbox")]).toEqual(["AA", A1]);
    cleanup();
    const w2 = world({ ...TWO_COMPANIES, mail: { AA: many, BB: [] } });
    await draw(w2, Object.fromEntries(q));
    expect(w2.inboxReads("AA")[0]?.args).toMatchObject({ p_connection: A1, p_before_id: expect.any(String) });
    expect(rowIds().length).toBeGreaterThan(0);
  });

  it("without a mailbox choice the list call carries no p_connection key at all (the app works before and after the SQL part)", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, {});
    for (const c of w.inboxReads()) expect(Object.keys(c.args).sort()).toEqual(["p_filter", "p_lane", "p_limit"]);
  });

  it("in All mode a company with two mailboxes has its chips beside its company chip; one with a single mailbox has none", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, {});
    const groups = screen.getAllByTestId("group-inbox-mailbox-chips");
    expect(groups.map((g) => g.getAttribute("data-lane"))).toEqual(["AA"]);
    expect(within(groups[0] as HTMLElement).getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual([`/group/inbox?company=AA&mailbox=${A1}`, `/group/inbox?company=AA&mailbox=${A2}`]);
  });
});

describe("T-327 review fixes", () => {
  const BETA_NONE: World = { boxes: { AA: TWO_COMPANIES.boxes.AA as Box[], BB: [] }, mail: { AA: TWO_COMPANIES.mail.AA as Msg[], BB: [] } };

  it("fix 1: a company with no mail view (nothing listed) whose cursor says end gets no chip, no name, no count and no line entry, on page 2", async () => {
    const w = world(BETA_NONE);
    await draw(w, { "c.BB": "end", "c.AA": `${at(80)}|a-2` });
    expect(screen.queryByTestId("group-inbox-company-chips")).toBeNull();
    expect(document.body.textContent).not.toContain("Beta");
    expect(hrefs().filter((h) => /BB/.test(h.split("?")[0] ?? "") || /company=BB/.test(h))).toEqual([]);
    expect(makeup()).toContain("across 2 mailboxes");
    expect(makeup()).not.toContain("Beta");
    expect(w.inboxReads("BB")).toHaveLength(0);
  });

  it("fix 1: ?company=<no mail view company>&c.<it>=end: the choice is dropped and all companies are read as usual", async () => {
    const w = world(BETA_NONE);
    const read = await draw(w, { company: "BB", "c.BB": "end" });
    expect(read.company).toBe("BB"); // looked up as a member; the page then drops it
    expect(w.inboxReads("AA")).toHaveLength(1);
    expect(rowIds()).toEqual(["a-1", "a-2", "a-3"]);
    expect(hrefs().filter((h) => /company=BB/.test(h))).toEqual([]);
    expect(document.body.textContent).not.toContain("Beta");
    expect(screen.queryAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page" && /Beta/.test(l.textContent ?? ""))).toEqual([]);
  });

  it("fix 1: a company with mail whose older mail is used up still counts: page 2 keeps 'across 3 mailboxes', the labels, and names its mailbox 'none on this screen'", async () => {
    const w = world(TWO_COMPANIES);
    await draw(w, { "c.BB": "end", "c.AA": `${at(100)}|a-1` });
    expect(makeup()).toBe("These 3 across 3 mailboxes: one@alpha.example.test (Alpha Co) 3, two@alpha.example.test (Alpha Co) none on this screen, me@beta.example.test (Beta Co) none on this screen");
    expect(screen.getAllByTestId("inbox-source-label")).toHaveLength(3);
    expect(w.inboxReads("BB")).toHaveLength(0);
    expect(w.rpc.filter((c) => c.lane === "BB").map((c) => c.fn)).toEqual(["briefing_coverage"]);
    expect(screen.getByTestId("group-inbox-company-chips")).toBeTruthy();
  });

  it("fix 1: an ended company whose Coverage fails: no chip, not counted, no notice", async () => {
    const w = world({ ...TWO_COMPANIES, coverageFails: ["BB"] });
    await draw(w, { "c.BB": "end" });
    expect(screen.queryByTestId("group-inbox-company-chips")).toBeNull();
    expect(screen.queryByTestId("group-lane-notice")).toBeNull();
    expect(document.body.textContent).not.toContain("Beta");
  });

  it("fix 2: a row from a connection Coverage does not list keeps the line, adds '{n} from a mailbox that is no longer connected', and is labelled so (no address, no Open in link)", async () => {
    const GONE = "00000000-0000-4000-8000-0000000a00ff";
    const w = world({ ...TWO_COMPANIES, mail: { AA: [...(TWO_COMPANIES.mail.AA as Msg[]), { id: "a-old", minute: 70, conn: GONE }], BB: TWO_COMPANIES.mail.BB as Msg[] } });
    await draw(w, {});
    expect(makeup()).toBe("The 5 newest across 3 mailboxes: one@alpha.example.test (Alpha Co) 3, me@beta.example.test (Beta Co) 1, two@alpha.example.test (Alpha Co) none on this screen, 1 from a mailbox that is no longer connected");
    expect(lineSum()).toBe(rowIds().length);
    const labels = screen.getAllByTestId("inbox-source-label").map((e) => e.textContent);
    expect(labels).toHaveLength(5);
    expect(labels[4]).toBe("Mailbox no longer connected");
    expect(screen.queryAllByTestId("inbox-open-in")).toHaveLength(0);
  });

  it("fix 2: a company whose Coverage FAILED (nothing known) keeps today's behaviour: its rows are unlabelled and there is no line", async () => {
    const w = world({ boxes: { AA: TWO_COMPANIES.boxes.AA as Box[], BB: [{ id: B1, account: "me@beta.example.test" }, { id: "00000000-0000-4000-8000-0000000b0002", account: "two@beta.example.test" }] }, mail: TWO_COMPANIES.mail, coverageFails: ["AA"] });
    await draw(w, {});
    expect(makeup()).toBeNull();
    expect(rowIds()).toHaveLength(4);
    // the two companies' rows: AA's (Coverage failed) carry no label; BB's carry theirs
    expect(screen.getAllByTestId("inbox-source-label").map((e) => e.textContent)).toEqual(["Gmail · me@beta.example.test"]);
  });

  it("fix 3: with a company chosen, another company's failed read draws nothing: no notice, no chip, no cursor in the Older link", async () => {
    const many: Msg[] = Array.from({ length: 60 }, (_, i) => ({ id: `a-${String(i).padStart(2, "0")}`, minute: 500 - i, conn: A1 }));
    const w = world({ ...TWO_COMPANIES, mail: { AA: many, BB: TWO_COMPANIES.mail.BB as Msg[] }, requireFails: ["BB"] });
    await draw(w, { company: "AA", "c.BB": "2026-11-01T00:00:00.000Z|b-9" });
    expect(screen.queryByTestId("group-lane-notice")).toBeNull();
    expect(document.body.textContent).not.toContain("Beta");
    const q = new URL(screen.getByTestId("group-inbox-older").getAttribute("href") ?? "", "http://x.test").searchParams;
    expect([...q.keys()].sort()).toEqual(["c.AA", "company"]);
  });

  it("fix 4: the line says 'The N newest' for All, 'The N newest unread' / 'The N newest important' with a filter, and 'These N' on a later page", async () => {
    const start = (m: string | null) => (m ? ` ${m}` : "");
    for (const [filter, word] of [["all", null], ["unread", "unread"], ["important", "important"]] as const) {
      cleanup();
      await draw(world(TWO_COMPANIES), { filter });
      expect(makeup(), filter).toMatch(new RegExp(`^The 4 newest${start(word)} across 3 mailboxes: `));
    }
    cleanup();
    await draw(world(TWO_COMPANIES), { filter: "unread", "c.AA": `${at(100)}|a-1` });
    expect(makeup()).toBe("These 4 across 3 mailboxes: one@alpha.example.test (Alpha Co) 3, me@beta.example.test (Beta Co) 1, two@alpha.example.test (Alpha Co) none on this screen");
  });
});
