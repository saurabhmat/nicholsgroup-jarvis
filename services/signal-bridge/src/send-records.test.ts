import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RECORD_KEEP_MS, SendRecords } from "./send-records";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "signal-records-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const A = "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1";
const C = "11111111-1111-4111-8111-111111111111";

describe("send records (spec 6.4)", () => {
  it("are kept 14 days and then deleted, files and memory", () => {
    const r = new SendRecords(dir);
    r.load();
    r.put({ action_id: A, connection_id: C, lane: "PKG", state: "sent", created_at: 1_000, timestamp: 5, results: ["SUCCESS"] });
    expect(statSync(join(dir, "sent", `${A}.json`)).mode & 0o777).toBe(0o600);
    expect(r.prune(1_000 + RECORD_KEEP_MS - 1)).toBe(0);
    expect(r.prune(1_000 + RECORD_KEEP_MS)).toBe(1);
    expect(r.get(A)).toBeUndefined();
    expect(() => readFileSync(join(dir, "sent", `${A}.json`))).toThrow();
  });

  it("a record left in `sending` by a crash is `unknown` after a restart, and the file says so", () => {
    const first = new SendRecords(dir);
    first.load();
    first.put({ action_id: A, connection_id: C, lane: "PKG", state: "sending", created_at: 1 });
    const second = new SendRecords(dir);
    expect(second.load()).toBe(0);
    expect(second.get(A)?.state).toBe("unknown");
    expect((JSON.parse(readFileSync(join(dir, "sent", `${A}.json`), "utf8")) as { state: string }).state).toBe("unknown");
  });

  it("an unreadable file is counted, not trusted, and does not stop the others", () => {
    const first = new SendRecords(dir);
    first.load();
    first.put({ action_id: A, connection_id: C, lane: "PKG", state: "sent", created_at: 1, timestamp: 2, results: [] });
    writeFileSync(join(dir, "sent", "b2b2b2b2-b2b2-42b2-82b2-b2b2b2b2b2b2.json"), "{ nope");
    writeFileSync(join(dir, "sent", "notes.txt"), "x");
    const second = new SendRecords(dir);
    expect(second.load()).toBe(1);
    expect(second.size).toBe(1);
  });

  it("hold no text and no recipient", () => {
    const r = new SendRecords(dir);
    r.load();
    r.put({ action_id: A, connection_id: C, lane: "PKG", state: "sent", created_at: 1, timestamp: 2, results: ["SUCCESS"] });
    expect(readFileSync(join(dir, "sent", `${A}.json`), "utf8")).toBe(JSON.stringify({ action_id: A, connection_id: C, lane: "PKG", state: "sent", created_at: 1, timestamp: 2, results: ["SUCCESS"] }));
  });
});
