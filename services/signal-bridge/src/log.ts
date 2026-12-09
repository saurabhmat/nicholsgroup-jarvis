// Logging of the relay (spec 6.5). The hosting service shows these lines to anyone with access to the account, so a line
// holds codes, counts, ids of the portal's own records and durations only. Never: message text, names, numbers, account ids,
// group ids, link URIs, secrets, signatures, variable values, or the environment.
//
// The logger enforces it in two ways: a field value is a number, a boolean, or a short token of safe characters (anything
// else is replaced by "[redacted]", so a stray message or error text cannot get through by accident), and the only free
// text that can reach the log is a line of signal-cli's own output, which goes through `scrubSignalCliLine` first.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, writeFileDurable } from "./files";

export type LogField = string | number | boolean | null;
export type LogFields = Record<string, LogField>;
export type LogSink = (line: string) => void;

const SAFE_TOKEN = /^[A-Za-z0-9_.:#-]{0,80}$/;
const EVENT_NAME = /^[a-z0-9_]{1,48}$/;

export const SCRUBBED_LINE = "[scrubbed signal-cli line]";
const NUMBER_SHAPED = /\+?\d{6,}/;
const UUID_SHAPED = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const BASE64_SHAPED = /[A-Za-z0-9+/_-]{20,}/;
const URI_SHAPED = /sgnl:|tsdevice|signal\.(me|group)|:\/\//i;
const LINE_MAX = 300;

/** A line of signal-cli's output, or the fixed replacement when it holds something shaped like a number, a UUID, a base64 id or a link. */
export function scrubSignalCliLine(line: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
  if (cleaned === "") return "";
  if (NUMBER_SHAPED.test(cleaned) || UUID_SHAPED.test(cleaned) || BASE64_SHAPED.test(cleaned) || URI_SHAPED.test(cleaned)) return SCRUBBED_LINE;
  return cleaned.length > LINE_MAX ? `${cleaned.slice(0, LINE_MAX)}...` : cleaned;
}

export type Logger = {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** one line of signal-cli's own output; scrubbed here, at most 100 a minute */
  cliLine(line: string): void;
};

export function createLogger(sink: LogSink, now: () => number = Date.now): Logger {
  let windowStart = 0;
  let inWindow = 0;
  let dropped = 0;
  const emit = (level: string, event: string, fields: LogFields = {}): void => {
    const out: Record<string, LogField> = { t: new Date(now()).toISOString(), level, event: EVENT_NAME.test(event) ? event : "invalid_event" };
    for (const [k, v] of Object.entries(fields)) {
      if (!/^[a-z0-9_]{1,32}$/.test(k) || k === "t" || k === "level" || k === "event") continue;
      out[k] = typeof v === "string" ? (SAFE_TOKEN.test(v) ? v : "[redacted]") : typeof v === "number" ? (Number.isFinite(v) ? v : null) : v;
    }
    sink(JSON.stringify(out));
  };
  return {
    info: (e, f) => emit("info", e, f),
    warn: (e, f) => emit("warn", e, f),
    error: (e, f) => emit("error", e, f),
    cliLine(line) {
      const t = now();
      if (t - windowStart >= 60_000) {
        if (dropped > 0) emit("warn", "signal_cli_lines_dropped", { count: dropped });
        windowStart = t;
        inWindow = 0;
        dropped = 0;
      }
      const scrubbed = scrubSignalCliLine(line);
      if (scrubbed === "") return;
      if (inWindow >= 100) {
        dropped += 1;
        return;
      }
      inWindow += 1;
      sink(JSON.stringify({ t: new Date(t).toISOString(), level: "info", event: "signal_cli", line: scrubbed }));
    },
  };
}

/** Keyed hash for telling people apart in a log without naming them: `peer#` + 8 hex characters of HMAC-SHA256(log_key, id). */
export function peerTag(logKey: string, id: string): string {
  return `peer#${createHmac("sha256", logKey).update(id).digest("hex").slice(0, 8)}`;
}
/** A hash of an event id for a log line: 8 hex characters. */
export function eventTag(eventId: string): string {
  return createHash("sha256").update(eventId).digest("hex").slice(0, 8);
}

/** The per-bridge log key: random, created on first start in `<relayDir>/log.key`, readable by the service user only. */
export function loadLogKey(relayDir: string): string {
  const path = join(relayDir, "log.key");
  if (existsSync(path)) {
    const key = readFileSync(path, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(key)) return key;
  }
  ensureDir(relayDir);
  const key = randomBytes(32).toString("hex");
  writeFileDurable(path, key);
  return key;
}
