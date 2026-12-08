// T-384: the sign-in server actions. A pasted code is cleaned before it is checked, an expired pending sign-in says so,
// the same address within a minute does not ask for a second code (the first stays valid), and "Send a new code" is held
// to one a minute. Mocks only; synthetic addresses.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  send: vi.fn(),
  verify: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (state.jar.has(n) ? { name: n, value: state.jar.get(n) as string } : undefined),
    set: (n: string, v: string) => void state.jar.set(n, v),
    delete: (o: { name: string }) => void state.jar.delete(o.name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@nichols/core/env/server", () => ({ getServerEnv: () => ({ APP_ENV: "local" }) }));
vi.mock("@/lib/guards", () => ({ auth: async () => ({ sendSignInCode: state.send, verifySignInCode: state.verify, signOut: vi.fn() }) }));

import { resendCode, sendCode, verifyCode } from "@/app/sign-in/actions";

const EMAIL = "owner@pubk.example.test";
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const to = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (e) {
    return (e as Error).message.replace("REDIRECT ", "");
  }
  throw new Error("no redirect");
};
const pending = () => JSON.parse(state.jar.get("signin_pending") ?? "null") as { email: string; next: string; attempts: number; sentAt: number } | null;
const setPending = (over: Partial<{ email: string; next: string; attempts: number; sentAt: number }> = {}) =>
  state.jar.set("signin_pending", JSON.stringify({ email: EMAIL, next: "/", attempts: 0, sentAt: Date.now() - 5 * 60_000, ...over }));

beforeEach(() => {
  state.jar.clear();
  state.send.mockReset().mockResolvedValue(undefined);
  state.verify.mockReset().mockResolvedValue(true);
});

describe("sendCode", () => {
  it("emails a code, remembers the address and when it was sent, and goes to the code page", async () => {
    expect(await to(() => sendCode(form({ email: ` ${EMAIL.toUpperCase()} `, next: "/finance" })))).toBe("/sign-in/verify");
    expect(state.send).toHaveBeenCalledTimes(1);
    const p = pending();
    expect(p?.email).toBe(EMAIL);
    expect(p?.next).toBe("/finance");
    expect(Date.now() - (p?.sentAt ?? 0)).toBeLessThan(5_000);
  });
  it("does not ask for a second code for the same address within the minute (a double click keeps the first code valid)", async () => {
    setPending({ sentAt: Date.now() - 10_000, attempts: 2 });
    expect(await to(() => sendCode(form({ email: EMAIL })))).toBe("/sign-in/verify");
    expect(state.send).not.toHaveBeenCalled();
    expect(pending()?.attempts).toBe(2);
  });
  it("emails again for another address, and for the same address after the minute", async () => {
    setPending({ sentAt: Date.now() - 10_000 });
    await to(() => sendCode(form({ email: "other@pubk.example.test" })));
    expect(state.send).toHaveBeenCalledTimes(1);
    setPending({ sentAt: Date.now() - 61_000 });
    await to(() => sendCode(form({ email: EMAIL })));
    expect(state.send).toHaveBeenCalledTimes(2);
  });
});

describe("verifyCode", () => {
  it("checks the digits of a pasted code and goes to the authenticator step", async () => {
    setPending({ next: "/finance" });
    expect(await to(() => verifyCode(form({ code: " 123 456\n" })))).toBe("/mfa?next=%2Ffinance");
    expect(state.verify).toHaveBeenCalledWith(EMAIL, "123456");
    expect(pending()).toBeNull();
  });
  it("says that the code expired when the pending sign-in is gone, without asking the auth service", async () => {
    expect(await to(() => verifyCode(form({ code: "123456" })))).toBe("/sign-in?error=expired");
    expect(state.verify).not.toHaveBeenCalled();
  });
  it("counts a wrong code and keeps the time the code was sent", async () => {
    state.verify.mockResolvedValue(false);
    const sentAt = Date.now() - 120_000;
    setPending({ sentAt, attempts: 1 });
    expect(await to(() => verifyCode(form({ code: "000000" })))).toBe("/sign-in/verify?error=code");
    expect(pending()).toMatchObject({ attempts: 2, sentAt });
  });
  it("ends the pending sign-in after the fifth wrong code", async () => {
    state.verify.mockResolvedValue(false);
    setPending({ attempts: 4 });
    expect(await to(() => verifyCode(form({ code: "000000" })))).toBe("/sign-in?error=attempts");
    expect(pending()).toBeNull();
  });
});

describe("resendCode", () => {
  it("says so when there is no pending sign-in", async () => {
    expect(await to(() => resendCode())).toBe("/sign-in?error=expired");
    expect(state.send).not.toHaveBeenCalled();
  });
  it("is held to one code a minute", async () => {
    setPending({ sentAt: Date.now() - 20_000 });
    expect(await to(() => resendCode())).toBe("/sign-in/verify?error=wait");
    expect(state.send).not.toHaveBeenCalled();
  });
  it("emails a new code to the pending address, resets the wrong-code count and keeps the return path", async () => {
    setPending({ sentAt: Date.now() - 90_000, attempts: 3, next: "/finance" });
    expect(await to(() => resendCode())).toBe("/sign-in/verify?sent=1");
    expect(state.send).toHaveBeenCalledWith(EMAIL);
    const p = pending();
    expect(p).toMatchObject({ email: EMAIL, attempts: 0, next: "/finance" });
    expect(Date.now() - (p?.sentAt ?? 0)).toBeLessThan(5_000);
  });
  it("reports an outage and leaves the pending sign-in as it was", async () => {
    state.send.mockRejectedValue(new Error("auth service unavailable"));
    const sentAt = Date.now() - 90_000;
    setPending({ sentAt, attempts: 3 });
    expect(await to(() => resendCode())).toBe("/sign-in/verify?error=unavailable");
    expect(pending()).toMatchObject({ attempts: 3, sentAt });
  });
});
