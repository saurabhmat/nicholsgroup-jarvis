import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { SYNTHETIC, startFakeSignalCli, type FakeSignalCli } from "../test/fake-signal-cli";
import { ALLOWED_METHODS, CLI_HOST_HEADER, CliClient, CliError } from "./cli-client";

let fake: FakeSignalCli | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});
const clientFor = async (): Promise<{ fake: FakeSignalCli; client: CliClient }> => {
  fake = await startFakeSignalCli({ accounts: [{ ...SYNTHETIC.accountA }] });
  return { fake, client: new CliClient({ port: Number(new URL(fake.url).port), timeoutMs: 300 }) };
};
const refused = async (p: Promise<unknown>): Promise<void> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(CliError);
  expect((e as CliError).code).toBe("refused");
};

describe("signal-cli client: the method allow-list (spec 6.3)", () => {
  it("allows exactly the eight methods", () => {
    expect([...ALLOWED_METHODS].sort()).toEqual(["deleteLocalAccountData", "finishLink", "listAccounts", "listContacts", "listGroups", "send", "startLink", "version"]);
  });

  it("refuses every method of the refused list and anything else, before any request is made", async () => {
    const { fake, client } = await clientFor();
    const methods = ["register", "verify", "unregister", "deleteAccount", "updateProfile", "setPin", "sendReceipt", "sendTyping", "sendReaction", "remoteDelete", "block", "joinGroup", "quitGroup", "updateGroup", "updateContact", "addDevice", "removeDevice", "submitRateLimitChallenge", "sendMessageRequestResponse", "getUserStatus", "toString", "__proto__", "constructor", "hasOwnProperty", "", "SEND", " send"];
    for (const m of methods) await refused(client.rpc(m, { account: "x" }));
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses the send shapes of 6.3: two recipients, attachments, mentions, quotes, edits, no recipient, both recipients, extra fields", async () => {
    const { fake, client } = await clientFor();
    const ok = { account: SYNTHETIC.accountA.number, recipient: [SYNTHETIC.contact.uuid], message: "hello" };
    const shapes: Record<string, unknown>[] = [
      { ...ok, recipient: [SYNTHETIC.contact.uuid, SYNTHETIC.accountB.aci] },
      { ...ok, recipient: SYNTHETIC.contact.uuid },
      { ...ok, recipient: [] },
      { ...ok, attachment: ["/etc/passwd"] },
      { ...ok, attachments: ["x"] },
      { ...ok, mention: ["0:1:x"] },
      { ...ok, quoteTimestamp: 1 },
      { ...ok, quoteAuthor: "x" },
      { ...ok, editTimestamp: 1 },
      { ...ok, sticker: "x" },
      { ...ok, notifySelf: true },
      { ...ok, groupId: SYNTHETIC.groupId },
      { account: ok.account, message: "hello" },
      { account: ok.account, groupId: SYNTHETIC.groupId, message: "" },
      { ...ok, message: "" },
      { recipient: ok.recipient, message: "hello" },
    ];
    for (const s of shapes) await refused(client.rpc("send", s));
    await refused(client.rpc("deleteLocalAccountData", { account: "x", ignoreRegistered: false }));
    await refused(client.rpc("deleteLocalAccountData", { account: "x", deleteAccount: true }));
    await refused(client.rpc("listContacts", { account: "x", allRecipients: true }));
    expect(fake.calls).toHaveLength(0);
  });

  it("sends the allowed shapes", async () => {
    const { fake, client } = await clientFor();
    expect(await client.rpc("version")).toEqual({ version: "0.14.11" });
    await client.rpc("send", { account: SYNTHETIC.accountA.number, recipient: [SYNTHETIC.contact.uuid], message: "hello" });
    expect(fake.callsOf("send")).toHaveLength(1);
  });

  it("every request carries Host: 127.0.0.1:7583 and Content-Type: application/json, and goes to 127.0.0.1", async () => {
    const seen: { url: string | undefined; headers: IncomingHttpHeaders }[] = [];
    const server = createServer((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", result: { version: "x" }, id: 1 }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      const client = new CliClient({ port, timeoutMs: 500 });
      await client.rpc("version");
      await client.check();
      expect(seen.map((s) => s.url)).toEqual(["/api/v1/rpc", "/api/v1/check"]);
      for (const s of seen) expect(s.headers.host).toBe(CLI_HOST_HEADER);
      expect(CLI_HOST_HEADER).toBe("127.0.0.1:7583");
      expect(seen[0]?.headers["content-type"]).toBe("application/json");
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });

  it("errors carry a code, never signal-cli's text", async () => {
    const { fake, client } = await clientFor();
    fake.switches.errors["version"] = { code: -1, message: "failed for +15550142 CANARYTEXT" };
    const e = await client.rpc("version").catch((x: unknown) => x as CliError);
    expect(e).toBeInstanceOf(CliError);
    expect((e as CliError).code).toBe("rpc");
    expect((e as CliError).message).not.toContain("CANARY");
    expect(JSON.stringify(e)).not.toContain("+1555");
    fake.switches.errors = {};
    fake.switches.hang["version"] = "before";
    expect(((await client.rpc("version").catch((x: unknown) => x)) as CliError).code).toBe("timeout");
    fake.switches.hang = {};
    fake.switches.rpcHttpStatus = 500;
    expect(((await client.rpc("version").catch((x: unknown) => x)) as CliError).code).toBe("http");
    await fake.stop();
    const down = (await client.rpc("version").catch((x: unknown) => x)) as CliError;
    expect([down.code, down.maybeDelivered]).toEqual(["unreachable", false]);
  });
});
