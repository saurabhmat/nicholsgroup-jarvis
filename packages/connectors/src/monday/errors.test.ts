import { describe, expect, it } from "vitest";
import { firstFatal, parseMondayErrors, safeCode, secondsToMidnightUtc, waitSeconds } from "./errors";

const body = (code: string | null, status?: number, extra: Record<string, unknown> = {}, message = "secret text") => ({ errors: [{ message, extensions: { ...(code ? { code } : {}), ...(status ? { status_code: status } : {}), ...extra } }] });

describe("parseMondayErrors (class, code, status and wait only: never the message)", () => {
  const cls = (b: unknown) => parseMondayErrors(b)[0]?.class;
  it("classifies every code of the documentation, inside an HTTP 200 body too", () => {
    expect(cls(body("Unauthorized", 401))).toBe("auth");
    expect(cls(body("Your ip is restricted", 401))).toBe("auth");
    expect(cls(body("UserUnauthorizedException", 403))).toBe("denied");
    expect(cls(body("USER_ACCESS_DENIED"))).toBe("denied");
    expect(cls(body("ResourceNotFoundException"))).toBe("not_found");
    expect(cls(body("InvalidBoardIdException"))).toBe("not_found");
    expect(cls(body("COMPLEXITY_BUDGET_EXHAUSTED", 429))).toBe("rate");
    expect(cls(body("IP_RATE_LIMIT_EXCEEDED", 429))).toBe("rate");
    expect(cls(body("maxConcurrencyExceeded", 429))).toBe("rate");
    expect(cls(body("DAILY_LIMIT_EXCEEDED", 429))).toBe("daily");
    expect(cls(body("REQUEST_MAX_COMPLEXITY_EXCEEDED"))).toBe("complexity");
    expect(cls(body("API_VERSION_REQUIRED", 400))).toBe("version");
    expect(cls(body("InvalidVersionException", 400))).toBe("version");
    expect(cls(body("ColumnValueException"))).toBe("other");
  });
  it("falls back to the status, then to the message wording (both spellings of the concurrency error)", () => {
    expect(cls(body(null, 429))).toBe("rate");
    expect(cls(body(null, 502))).toBe("transient");
    expect(cls(body(null, 403))).toBe("denied");
    expect(cls(body(null, undefined, {}, "Concurrency limit exceeded"))).toBe("rate");
    expect(cls(body(null, undefined, {}, "Minute limit rate exceeded"))).toBe("rate");
    expect(cls(body(null, undefined, {}, "daily limit reached"))).toBe("daily");
  });
  it("reads the older single-error shape", () => {
    expect(parseMondayErrors({ error_code: "ComplexityException", error_message: "x", status_code: 429 })[0]).toMatchObject({ class: "rate", code: "ComplexityException", status: 429 });
  });
  it("keeps no message text and only an identifier-like code", () => {
    const [e] = parseMondayErrors(body("some code", 400, { retry_in_seconds: 12 }, "TASK-NAME-CANARY quoted"));
    expect(JSON.stringify(e)).not.toContain("CANARY");
    expect(e?.retryIn).toBe(12);
    expect(safeCode("a b")).toBe("a b");
    expect(safeCode("<script>")).toBeNull();
    expect(safeCode("x".repeat(100))).toBeNull();
    expect(safeCode(5)).toBeNull();
    expect(parseMondayErrors(null)).toEqual([]);
    expect(parseMondayErrors({ errors: "no" })).toEqual([]);
  });
  it("the call stops on the most serious class", () => {
    const items = parseMondayErrors({ errors: [{ extensions: { code: "ResourceNotFoundException" } }, { extensions: { code: "DAILY_LIMIT_EXCEEDED" } }, { extensions: { code: "Unauthorized" } }] });
    expect(firstFatal(items)?.class).toBe("auth");
    expect(firstFatal(parseMondayErrors(body("UserUnauthorizedException", 403)))).toBeNull();
  });
});

describe("waitSeconds: the largest of retry_in_seconds, Retry-After and RateLimit, at least 60 and at most a day", () => {
  it("takes the largest", () => {
    expect(waitSeconds({ retryIn: [30, 90], retryAfterHeader: "120", rateLimitHeader: "limit=1000, remaining=0, reset=200" })).toBe(200);
  });
  it("reads the t parameter of a structured RateLimit header", () => {
    expect(waitSeconds({ rateLimitHeader: '"default";r=0;t=75' })).toBe(75);
  });
  it("is at least 60 seconds and at most a day", () => {
    expect(waitSeconds({})).toBe(60);
    expect(waitSeconds({ retryIn: [5] })).toBe(60);
    expect(waitSeconds({ retryAfterHeader: "999999999" })).toBe(86_400);
  });
  it("ignores values that are not whole seconds", () => {
    expect(waitSeconds({ retryAfterHeader: "Wed, 21 Oct 2026 07:28:00 GMT", rateLimitHeader: "t=abc" })).toBe(60);
  });
});

describe("secondsToMidnightUtc", () => {
  it("counts to the next UTC midnight", () => {
    expect(secondsToMidnightUtc(Date.UTC(2026, 11, 7, 23, 59, 0))).toBe(60);
    expect(secondsToMidnightUtc(Date.UTC(2026, 11, 7, 0, 0, 0))).toBe(86_400);
    expect(secondsToMidnightUtc(Date.UTC(2026, 11, 31, 12, 0, 0))).toBe(12 * 3600);
  });
});

describe("cursor errors (C-M1)", () => {
  it("an expired or invalid cursor is its own class, and not fatal for a call", async () => {
    const { parseMondayErrors, firstFatal, isCursorError } = await import("./errors");
    for (const code of ["CursorExpiredError", "InvalidCursorException"]) {
      const items = parseMondayErrors({ errors: [{ message: "x", extensions: { code } }] });
      expect(items[0]?.class).toBe("cursor");
      expect(firstFatal(items)).toBeNull();
      expect(isCursorError(code)).toBe(true);
    }
    expect(isCursorError("Unauthorized")).toBe(false);
  });
});
