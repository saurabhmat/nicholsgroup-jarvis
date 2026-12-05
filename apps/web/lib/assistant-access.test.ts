// T-366: "may this person use the chat here today": configured AND at least one usable tool category; any error is no.
import { afterEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ configured: true, throws: false }));
vi.mock("@nichols/ai/config", () => ({
  getLLMProvider: () => {
    if (provider.throws) throw new Error("boom");
    return { configured: provider.configured };
  },
}));
import { assistantAccess } from "./assistant-access";

const client = (data: unknown, error: unknown = null) => ({ schema: () => ({ rpc: async () => ({ data, error }) }) });
afterEach(() => Object.assign(provider, { configured: true, throws: false }));

describe("assistantAccess", () => {
  it("yes when configured and a tool category is usable; the labels follow the categories", async () => {
    expect(await assistantAccess(client(["email", "calendar"]) as never, "PKG")).toEqual({ configured: true, usable: ["Email", "Calendar"], allowed: true });
    // T-368: a company whose policy lists teams shows it as a source; a policy of teams alone is enough to use the chat.
    expect(await assistantAccess(client(["email", "teams"]) as never, "PKG")).toEqual({ configured: true, usable: ["Email", "Teams"], allowed: true });
    expect(await assistantAccess(client(["teams"]) as never, "PKG")).toEqual({ configured: true, usable: ["Teams"], allowed: true });
  });
  it("no when the AI is not configured", async () => {
    provider.configured = false;
    expect((await assistantAccess(client(["email"]) as never, "PKG")).allowed).toBe(false);
  });
  it("no when no category is usable (none, or only ones the chat has no tool for)", async () => {
    expect((await assistantAccess(client([]) as never, "PKG")).allowed).toBe(false);
    expect((await assistantAccess(client(["brain_import"]) as never, "PKG")).allowed).toBe(false);
  });
  it("no on any error", async () => {
    expect((await assistantAccess(client(null, { message: "x" }) as never, "PKG")).allowed).toBe(false);
    provider.throws = true;
    expect((await assistantAccess(client(["email"]) as never, "PKG")).allowed).toBe(false);
  });
});
