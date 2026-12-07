// POST /api/lanes/<CODE>/tasks/edit (T-382): "the person's click is the approval" for a Monday edit. Every refusal in the documented order, the proof that `userId`, `email` and `rpc` come from the SAME
// `requireLane` session and never from the body, that the company comes from the URL only, that each result of `runMondayEdit` is passed on as fixed codes, that a thrown error is one fixed answer without
// anything from the body, and the per-person limiter. `runMondayEdit` itself is faked here (its rules are tested in packages/modules/approvals; the real one runs in tasks-edit-e2e.test.ts). Synthetic data only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import type { MondayEditResult } from "@nichols/approvals/monday-intent";
import type { MondayEditInput } from "@nichols/approvals/server";
import { createTasksRoutes, EDIT_BUDGET_MS, EDIT_LIMIT_MAX, EDIT_MAX_DURATION_S, TASKS_LIMIT_WINDOW_MS } from "@/lib/tasks-api";
import { createWindowLimiter } from "@/lib/teams-activity";
import { readFileSync } from "node:fs";

afterEach(() => vi.restoreAllMocks());
const ME = "00000000-0000-4000-8000-0000000000aa";
const EMAIL = "person@example.test";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const B1 = "9000000001";
const B2 = "9000000002";
const CANARY_NAME = "CANARY-NAME-7731";
const CANARY_VALUE = "CANARY-VALUE-5519";
const CANARY_COMMENT = "CANARY-COMMENT-9902";

type Opts = {
  views?: string[];
  moduleVisible?: boolean;
  laneError?: unknown;
  email?: string | null;
  run?: (input: MondayEditInput) => Promise<MondayEditResult> | MondayEditResult;
  runEdit?: false;
  limiter?: { take(key: string): number };
  now?: () => number;
};
function setup(opts: Opts = {}) {
  const log = { lanes: [] as string[], runs: [] as MondayEditInput[], errors: [] as string[], rpcCalls: [] as string[] };
  const client = {
    schema: () => ({
      rpc: async (fn: string, args: Record<string, unknown>) => {
        log.rpcCalls.push(fn);
        if (fn === "allowed_lanes") return { data: (opts.views ?? ["projects"]).includes(args.p_view as string) ? ["AAA", "BBB"] : [], error: null };
        if (fn === "has_lane_role") return { data: true, error: null };
        return { data: null, error: null };
      },
    }),
  };
  const saved: MondayEditResult = { status: "saved", actionId: ID(1), reason: null };
  const run = vi.fn(async (input: MondayEditInput) => {
    log.runs.push(input);
    return opts.run ? await opts.run(input) : saved;
  });
  const routes = createTasksRoutes({
    guards: async () => ({
      requireLane: async (l: string) => {
        log.lanes.push(l);
        if (opts.laneError) throw opts.laneError;
        return { client, session: { userId: ME, ...(opts.email === null ? {} : { email: opts.email ?? EMAIL }) }, laneId: l } as never;
      },
    }),
    service: {} as never,
    gate: async () => ({ limited: false, newsShown: true, visible: () => opts.moduleVisible !== false }),
    limiter: { take: () => 0 },
    ...(opts.runEdit === false ? {} : { runEdit: run }),
    editLimiter: opts.limiter ?? { take: () => 0 },
    ...(opts.now ? { now: opts.now } : {}),
  });
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void log.errors.push(a.join(" ")));
  return { routes, log, run };
}

const JSON_SAME = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
const post = (body: unknown, lane = "AAA", headers: Record<string, string> = JSON_SAME, raw?: string) =>
  new Request(`http://localhost:3000/api/lanes/${lane}/tasks/edit`, { method: "POST", headers, body: raw ?? JSON.stringify(body) });
const bodyOf = async (r: Response) => (await r.json()) as Record<string, unknown>;
const cell = (n = 1, over: Record<string, unknown> = {}) => ({ kind: "update", boardId: B1, clientRequestId: ID(n), itemId: "9000000101", values: { text_1: CANARY_VALUE }, before: { text_1: "old" }, ...over });
const archive = (n: number, board = B1) => ({ kind: "archive", boardId: board, clientRequestId: ID(n), itemId: String(9000000200 + n), columnId: "status", beforeLabelIndex: 1 });
const one = (intent: unknown) => ({ intents: [intent] });

describe("the guards of the edit route, in order", () => {
  it("a cross-site request, a foreign Origin, a missing JSON type and a bad lane id are refused before anything is read", async () => {
    const { routes, log, run } = setup();
    expect((await routes.edit(post(one(cell()), "AAA", { ...JSON_SAME, "sec-fetch-site": "cross-site" }), "AAA")).status).toBe(403);
    expect((await routes.edit(post(one(cell()), "AAA", { ...JSON_SAME, "sec-fetch-site": "same-site" }), "AAA")).status).toBe(403);
    expect((await routes.edit(post(one(cell()), "AAA", { ...JSON_SAME, origin: "https://evil.example.test" }), "AAA")).status).toBe(403);
    expect((await routes.edit(post(one(cell()), "AAA", { "sec-fetch-site": "same-origin", "content-type": "text/plain" }), "AAA")).status).toBe(415);
    expect((await routes.edit(post(one(cell()), "AAA", { "sec-fetch-site": "same-origin" }), "AAA")).status).toBe(415);
    expect((await routes.edit(post(one(cell()), "aaa"), "aaa")).status).toBe(404);
    expect(log.lanes).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
  it("an Origin equal to the request's own origin is accepted", async () => {
    const { routes, run } = setup();
    expect((await routes.edit(post(one(cell()), "AAA", { ...JSON_SAME, origin: "http://localhost:3000" }), "AAA")).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("no session (401), AAL1 (403), not a member (404), the module hidden (404) and no projects view (404) are fixed refusals; nothing is proposed", async () => {
    for (const [laneError, status] of [[new AuthError("no_session"), 401], [new AuthError("mfa_required"), 403], [new AuthError("forbidden"), 404]] as const) {
      const { routes, run } = setup({ laneError });
      const r = await routes.edit(post(one(cell())), "AAA");
      expect(r.status).toBe(status);
      expect(run).not.toHaveBeenCalled();
    }
    const hidden = setup({ moduleVisible: false });
    expect((await hidden.routes.edit(post(one(cell())), "AAA")).status).toBe(404);
    const noView = setup({ views: [] });
    expect((await noView.routes.edit(post(one(cell())), "AAA")).status).toBe(404);
    expect(hidden.run).not.toHaveBeenCalled();
    expect(noView.run).not.toHaveBeenCalled();
  });
  it("the limiter is checked after the session and before the body: 429 with Retry-After, nothing proposed", async () => {
    const { routes, run } = setup({ limiter: { take: () => 7 } });
    const r = await routes.edit(post(one(cell())), "AAA");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("7");
    expect(run).not.toHaveBeenCalled();
  });
  it("without `runEdit` wired the route answers 503; a session without a sign-in address is a 503 too (a comment needs it)", async () => {
    expect((await setup({ runEdit: false }).routes.edit(post(one(cell())), "AAA")).status).toBe(503);
    const noMail = setup({ email: null });
    expect((await noMail.routes.edit(post(one(cell())), "AAA")).status).toBe(503);
    expect(noMail.run).not.toHaveBeenCalled();
  });
});

describe("the body", () => {
  const refused = async (body: unknown, raw?: string) => {
    const { routes, run } = setup();
    const r = await routes.edit(post(body, "AAA", JSON_SAME, raw), "AAA");
    expect(run).not.toHaveBeenCalled();
    return r;
  };
  it("a body over the limit is refused unread (413); not JSON, not an object, an empty list are 400", async () => {
    expect((await refused(null, "x".repeat(140_000))).status).toBe(413);
    expect((await refused(null, "not json")).status).toBe(400);
    expect((await refused([])).status).toBe(400);
    expect((await refused({ intents: [] })).status).toBe(400);
    expect((await refused({})).status).toBe(400);
  });
  it("an unknown key anywhere is refused, never ignored (the intent, its values' keys, the body)", async () => {
    expect((await refused({ ...one(cell()), extra: 1 })).status).toBe(400);
    expect((await refused(one({ ...cell(), extra: 1 }))).status).toBe(400);
    expect((await refused(one({ ...cell(), kind: "delete_board" }))).status).toBe(400);
  });
  it("a body that carries `email`, `userId`, `laneId`, `rpc` or `actor` is refused: the person and the company are the session's and the URL's only", async () => {
    for (const key of ["email", "userId", "laneId", "rpc", "actor", "lane"]) {
      expect((await refused({ ...one(cell()), [key]: "AAA" })).status, key).toBe(400);
      expect((await refused(one({ ...cell(), [key]: "AAA" }))).status, key).toBe(400);
    }
  });
  it("a malformed request id (upper case, short, not a UUID) and a duplicate request id are refused", async () => {
    expect((await refused(one(cell(1, { clientRequestId: "ABCDEF00-0000-4000-8000-000000000001" })))).status).toBe(400);
    expect((await refused(one(cell(1, { clientRequestId: "not-a-uuid" })))).status).toBe(400);
    expect((await refused({ intents: [archive(1), { ...archive(2), clientRequestId: ID(1) }] })).status).toBe(400);
  });
  it("several intents are accepted only as an archive of ONE board, at most 50, each task once", async () => {
    expect((await refused({ intents: [cell(1), cell(2)] })).status).toBe(400); // not an archive
    expect((await refused({ intents: [archive(1, B1), archive(2, B2)] })).status).toBe(400); // two boards
    expect((await refused({ intents: [archive(1), { ...archive(1), clientRequestId: ID(2) }] })).status).toBe(400); // the same task twice
    expect((await refused({ intents: Array.from({ length: 51 }, (_, i) => archive(i + 1)) })).status).toBe(400); // 51
    const { routes, run } = setup();
    const r = await routes.edit(post({ intents: Array.from({ length: 50 }, (_, i) => archive(i + 1)) }), "AAA");
    expect(r.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(50);
  });
});

describe("what reaches runMondayEdit", () => {
  it("the company is the URL's, `userId`, `email` and `rpc` are the SAME requireLane session's; the intent is the parsed body", async () => {
    const { routes, log } = setup();
    expect((await routes.edit(post(one(cell())), "AAA")).status).toBe(200);
    expect((await routes.edit(post(one(cell(2))), "BBB")).status).toBe(200);
    expect(log.lanes).toEqual(["AAA", "BBB"]);
    expect(log.runs.map((r) => r.laneId)).toEqual(["AAA", "BBB"]); // AAA's route never passes BBB's lane, and the other way round
    for (const r of log.runs) {
      expect(r.userId).toBe(ME);
      expect(r.email).toBe(EMAIL);
      expect(typeof r.rpc).toBe("function");
    }
    // the rpc is the session client's `core` rpc (propose, approve and reject run as THIS person)
    await log.runs[0]?.rpc("act_reject", {});
    expect(log.rpcCalls).toContain("act_reject");
    expect(log.runs[0]?.intent).toMatchObject({ kind: "update", boardId: B1, itemId: "9000000101", clientRequestId: ID(1) });
  });
  it("a request for AAA that names a board of BBB still goes to AAA's lane only (the board guard of runMondayEdit refuses it there); it is never routed to BBB", async () => {
    const { routes, log } = setup();
    await routes.edit(post(one(cell(1, { boardId: "9100000001" }))), "AAA");
    expect(log.runs.map((r) => r.laneId)).toEqual(["AAA"]);
    expect(log.lanes).toEqual(["AAA"]);
  });
  it("a request that carries a lane in the query string or a header changes nothing", async () => {
    const { routes, log } = setup();
    const req = new Request("http://localhost:3000/api/lanes/AAA/tasks/edit?laneId=BBB&email=x@example.test", { method: "POST", headers: { ...JSON_SAME, "x-lane": "BBB" }, body: JSON.stringify(one(cell())) });
    await routes.edit(req, "AAA");
    expect(log.runs[0]?.laneId).toBe("AAA");
    expect(log.runs[0]?.email).toBe(EMAIL);
  });
});

describe("what comes back", () => {
  it("each result of runMondayEdit is passed on as its fixed codes", async () => {
    const cases: MondayEditResult[] = [
      { status: "saved", actionId: ID(11), reason: null },
      { status: "not_saved", actionId: null, reason: "not_live" },
      { status: "not_saved", actionId: ID(12), reason: "step_up_required" },
      { status: "changed_in_monday", actionId: null, reason: "changed_in_monday" },
      { status: "unknown", actionId: ID(13), reason: "outcome_unknown" },
    ];
    for (const result of cases) {
      const { routes } = setup({ run: () => result });
      const r = await routes.edit(post(one(cell())), "AAA");
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(await bodyOf(r)).toEqual({ results: [result] });
    }
  });
  it("anything that is not a known status, a UUID or a known reason is replaced by a fixed code, never passed on", async () => {
    const odd = { status: "exploded", actionId: "boards/9000000001 secret", reason: `Monday said: ${CANARY_NAME}` } as unknown as MondayEditResult;
    const { routes } = setup({ run: () => odd });
    const out = await bodyOf(await routes.edit(post(one(cell())), "AAA"));
    expect(out).toEqual({ results: [{ status: "unknown", actionId: null, reason: "refused" }] });
    expect(JSON.stringify(out)).not.toContain(CANARY_NAME);
    const nothing = setup({ run: () => ({}) as unknown as MondayEditResult });
    expect(await bodyOf(await nothing.routes.edit(post(one(cell())), "AAA"))).toEqual({ results: [{ status: "unknown", actionId: null, reason: "outcome_unknown" }] });
  });
  it("a thrown error is one fixed answer: an unknown outcome, the class only in the log, nothing from the body anywhere", async () => {
    const { routes, log } = setup({
      run: () => {
        throw new Error(`boom ${CANARY_NAME} ${CANARY_VALUE} ${CANARY_COMMENT}`);
      },
    });
    const intent = { kind: "comment", boardId: B1, clientRequestId: ID(1), itemId: "9000000101", text: CANARY_COMMENT, textSha256: "a".repeat(64) };
    const r = await routes.edit(post(one(intent)), "AAA");
    const text = JSON.stringify(await bodyOf(r));
    expect(r.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ results: [{ status: "unknown", actionId: null, reason: "outcome_unknown" }] });
    for (const c of [CANARY_NAME, CANARY_VALUE, CANARY_COMMENT]) {
      expect(text).not.toContain(c);
      expect(log.errors.join("\n")).not.toContain(c);
    }
    expect(log.errors.join("\n")).toContain("Error"); // the class
  });
  it("canaries in a name, a value and a comment never reach a log, even when the step answers normally or refuses", async () => {
    const { routes, log } = setup({ run: () => ({ status: "not_saved", actionId: null, reason: "value" }) });
    await routes.edit(post(one({ ...cell(), name: CANARY_NAME, before: { text_1: "x", name: "y" } })), "AAA");
    await routes.edit(post(one({ kind: "create_item", boardId: B1, clientRequestId: ID(2), groupId: "topics", name: CANARY_NAME })), "AAA");
    expect(log.errors.join("\n")).not.toMatch(/CANARY/);
  });
  it("an archive runs its actions one after the other; one that fails does not stop the rest; the answers are in the same order", async () => {
    const order: string[] = [];
    let n = 0;
    const { routes } = setup({
      run: async (i) => {
        order.push((i.intent as { itemId: string }).itemId);
        n += 1;
        if (n === 2) return { status: "not_saved", actionId: null, reason: "item_gone" };
        if (n === 3) throw new Error("x");
        return { status: "saved", actionId: ID(100 + n), reason: null };
      },
    });
    const r = await bodyOf(await routes.edit(post({ intents: [archive(1), archive(2), archive(3), archive(4)] }), "AAA"));
    expect(order).toEqual(["9000000201", "9000000202", "9000000203", "9000000204"]);
    expect((r.results as { status: string }[]).map((x) => x.status)).toEqual(["saved", "not_saved", "unknown", "saved"]);
  });
  it("an archive stops starting new actions near the function's limit: the rest are 'not saved', never proposed", async () => {
    let t = 0;
    const { routes, run } = setup({
      now: () => t,
      run: async () => {
        t += EDIT_BUDGET_MS / 2 + 1; // each action takes just over half of the budget
        return { status: "saved", actionId: ID(1), reason: null };
      },
    });
    const r = await bodyOf(await routes.edit(post({ intents: [archive(1), archive(2), archive(3), archive(4)] }), "AAA"));
    expect((r.results as { status: string; reason: string | null }[]).map((x) => `${x.status}:${x.reason}`)).toEqual(["saved:null", "saved:null", "not_saved:unavailable", "not_saved:unavailable"]);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("the limiter and the time limit", () => {
  it("120 edits a minute per person and company: its own bucket; the 121st waits; another company is not affected", async () => {
    let t = 1_000_000;
    const limiter = createWindowLimiter(EDIT_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS, () => t);
    const { routes } = setup({ limiter });
    expect(EDIT_LIMIT_MAX).toBeGreaterThanOrEqual(60);
    for (let i = 0; i < EDIT_LIMIT_MAX; i += 1) expect((await routes.edit(post(one(cell(i + 1))), "AAA")).status).toBe(200);
    const over = await routes.edit(post(one(cell(500))), "AAA");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await routes.edit(post(one(cell(501))), "BBB")).status).toBe(200); // the bucket is per company
    t += TASKS_LIMIT_WINDOW_MS + 1;
    expect((await routes.edit(post(one(cell(502))), "AAA")).status).toBe(200);
  });
  it("the route file sets maxDuration to the number the logic is written for", () => {
    const src = readFileSync(new URL("../app/api/lanes/[laneId]/tasks/edit/route.ts", import.meta.url), "utf8");
    expect(src).toMatch(new RegExp(`export const maxDuration = ${String(EDIT_MAX_DURATION_S)};`));
    expect(EDIT_BUDGET_MS).toBeLessThan(EDIT_MAX_DURATION_S * 1000);
  });
});
