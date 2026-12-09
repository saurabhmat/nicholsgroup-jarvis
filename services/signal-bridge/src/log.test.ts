import { describe, expect, it } from "vitest";
import { SCRUBBED_LINE, createLogger, eventTag, loadLogKey, peerTag, scrubSignalCliLine } from "./log";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("scrubSignalCliLine (spec 6.5)", () => {
  it("replaces a line holding a number, a UUID, a base64 id or a link", () => {
    for (const line of [
      "Sending to +15550142 failed",
      "user 99999999-aaaa-4bbb-8ccc-dddddddddddd not found",
      "group QWxwaGFDb0dyb3VwSWRGb3JUZXN0c09ubHkxMjM0NTY3ODk= left",
      "sgnl://linkdevice?uuid=FAKE1&pub_key=FAKE1",
      "see https://example.test/x",
      "id 15550142",
    ]) expect(scrubSignalCliLine(line), line).toBe(SCRUBBED_LINE);
  });
  it("keeps an ordinary line, cut at 300 characters, with control characters removed", () => {
    expect(scrubSignalCliLine("INFO Started")).toBe("INFO Started");
    expect(scrubSignalCliLine("a\u0007b\u001b[0m c")).not.toMatch(/[\u0000-\u001f]/);
    expect(scrubSignalCliLine("word ".repeat(100)).length).toBeLessThanOrEqual(303);
    expect(scrubSignalCliLine("   ")).toBe("");
  });
});

describe("logger", () => {
  it("writes JSON lines; a value that is not a short safe token is redacted, and bad field names are dropped", () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l), () => 0);
    log.info("sent", { lane: "PKG", count: 2, ok: true, text: "hello there, this is free text", "bad key": "x" });
    const o = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(o).toMatchObject({ event: "sent", lane: "PKG", count: 2, ok: true, text: "[redacted]" });
    expect(o["bad key"]).toBeUndefined();
  });
  it("lets at most 100 signal-cli lines through a minute and says how many were dropped", () => {
    const lines: string[] = [];
    let t = 0;
    const log = createLogger((l) => lines.push(l), () => t);
    for (let i = 0; i < 150; i += 1) log.cliLine(`INFO line ${i}`);
    expect(lines).toHaveLength(100);
    t = 61_000;
    log.cliLine("INFO later");
    expect(lines.some((l) => l.includes("signal_cli_lines_dropped") && l.includes('"count":50'))).toBe(true);
  });
  it("tags are keyed hashes and do not hold the id", () => {
    expect(peerTag("a".repeat(64), "id-1")).toMatch(/^peer#[0-9a-f]{8}$/);
    expect(peerTag("a".repeat(64), "id-1")).not.toBe(peerTag("b".repeat(64), "id-1"));
    expect(eventTag("x")).toMatch(/^[0-9a-f]{8}$/);
  });
  it("the log key is created once, mode 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "signal-key-"));
    try {
      const k = loadLogKey(dir);
      expect(k).toMatch(/^[0-9a-f]{64}$/);
      expect(loadLogKey(dir)).toBe(k);
      expect(statSync(join(dir, "log.key")).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
