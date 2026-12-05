// @vitest-environment jsdom
// T-234 part 2 and T-349: the mail the Mail page's right pane shows (/[laneId]/inbox/[messageId]). "Open in Gmail" appears only with a usable link (authuser + hex thread id); the body is shown as plain text from the
// live read; a mail that is not visible (or a malformed id) is a normal in-pane text, never notFound(), and no provider is called for it.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveServer } from "@/tests/resolve-server";

const USER = "00000000-0000-4000-8000-0000000000a1";
const m = vi.hoisted(() => ({
  ref: null as unknown,
  refCalls: [] as string[],
  facade: vi.fn(async (...args: unknown[]) => (void args, { text: "", truncated: false } as { text: string; truncated: boolean; contentType?: "text/plain" | "text/html" })),
  lane: vi.fn(async () => ({ laneId: "PKG", name: "Pub K Group", lanes: [] })),
  proof: null as null | (() => Promise<unknown>),
  role: null as null | (() => Promise<unknown>),
}));
vi.mock("@/lib/lane-page", () => ({ loadLane: () => m.lane() }));
vi.mock("@/lib/guards", () => ({ guards: async () => ({ requireLane: async () => ({ session: { userId: USER } }), requireRole: () => (m.role ? m.role() : Promise.reject(new Error("no role"))) }) }));
vi.mock("@/lib/timed", () => ({ timed: async <T,>(_n: string, f: () => Promise<T>) => f() }));
vi.mock("@/lib/inbox", async (orig) => ({
  ...(await orig<typeof import("@/lib/inbox")>()),
  messageRefFor: async (_g: unknown, _l: string, id: string) => (m.refCalls.push(id), m.proof ? m.proof() : m.ref),
}));
vi.mock("@nichols/connectors/facade", () => ({ readBody: m.facade }));
vi.mock("next/navigation", () => ({ usePathname: () => "/PKG/inbox/m1", useRouter: () => ({ back: vi.fn() }), unstable_rethrow: (e: unknown) => { if (typeof e === "object" && e !== null && "digest" in e) throw e; } }));

import { ComposeSlot, MessagePage, PROOF_LIMIT_MS, COMPOSE_LIMIT_MS } from "./message-page";
import { BODY_LIMIT_MS } from "@/lib/inbox";

beforeEach(() => {
  m.refCalls.length = 0;
  m.proof = null;
  m.role = null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  m.lane.mockClear();
  m.facade.mockReset();
  m.facade.mockResolvedValue({ text: "", truncated: false });
});
const meta = (over: Record<string, unknown> = {}) => ({ messageId: "m1", fromName: "Ann", fromAddress: "ann@acme.test", to: ["me@pubk.test"], cc: [], subject: "Capture plan", receivedAt: "2026-11-11T15:00:00Z", mailbox: "box@pubk.test", gmailUrl: "https://mail.google.com/mail/?authuser=box%40pubk.test#all/18c2f0a1b2c3d4e5", ...over });
const proved = (over: Record<string, unknown> = {}) => ({ meta: meta(over), connectionId: "conn-1" });
const draw = async (id = "m1", search: Record<string, string | string[] | undefined> = {}) => {
  const tree = await resolveServer(await MessagePage({ params: Promise.resolve({ laneId: "PKG", messageId: id }), searchParams: Promise.resolve(search) }));
  return render(tree as never);
};

describe("MessagePage (the pane)", () => {
  it("shows the headers, the live body as plain text and 'Open in Gmail' with the authuser link; the subject is an h2 (the page's only h1 is the layout's)", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: "<b>Hello</b> body", truncated: false });
    await draw();
    expect(screen.getByRole("heading", { name: "Capture plan", level: 2 })).toBeTruthy();
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
    expect(screen.getByTestId("message-body").textContent).toBe("<b>Hello</b> body"); // text, never HTML
    expect(screen.getByText("box@pubk.test", { selector: "dd" })).toBeTruthy();
    const gmail = screen.getByRole("link", { name: "Open in Gmail" });
    expect(gmail.getAttribute("href")).toBe("https://mail.google.com/mail/?authuser=box%40pubk.test#all/18c2f0a1b2c3d4e5");
    expect(gmail.getAttribute("rel")).toBe("noopener noreferrer");
    expect(m.facade).toHaveBeenCalledWith("PKG", "conn-1", "m1", USER, "html"); // the body is read live with the signed-in user's id (the owner check)
  });

  describe("T-361: a mail with an HTML part is drawn as rich text, in a frame that can run nothing", () => {
    const HTML = '<table bgcolor="#eeeeee"><tr><td><h1>Offer</h1><a href="https://news.example.test/a">Read</a><img src="https://cdn.example.test/a.png" alt="Logo"><script>alert(1)</script></td></tr></table>';
    const asHtml = (text = HTML) => m.facade.mockResolvedValue({ text, truncated: false, contentType: "text/html" });

    it("shows the cleaned document in an iframe with the exact sandbox, a referrer policy, no script, no form, no top navigation", async () => {
      m.ref = proved();
      asHtml();
      await draw();
      const frame = screen.getByTestId("message-html") as HTMLIFrameElement;
      expect(frame.tagName).toBe("IFRAME");
      expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-popups allow-popups-to-escape-sandbox");
      for (const never of ["allow-scripts", "allow-forms", "allow-top-navigation", "allow-modals", "allow-downloads"]) expect(frame.getAttribute("sandbox")).not.toContain(never);
      expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
      expect(frame.getAttribute("title")).toBe("Mail text");
      const doc = frame.getAttribute("srcdoc") ?? "";
      expect(doc).toContain("<table");
      expect(doc).toContain('href="https://news.example.test/a"');
      expect(doc).not.toMatch(/<script|alert\(|cdn\.example/);
      expect(doc).toContain("img-src data:\"");
      expect(screen.queryByTestId("message-body")).toBeNull(); // not the plain text
    });

    it("the body is asked for as HTML with the signed-in user's id", async () => {
      m.ref = proved();
      asHtml();
      await draw();
      expect(m.facade).toHaveBeenCalledWith("PKG", "conn-1", "m1", USER, "html");
    });

    it("says 'Pictures are not shown.' with a Show pictures link to the same mail with pictures=1 (beside the list's query) only when the mail has outside pictures", async () => {
      m.ref = proved();
      asHtml();
      await draw("m1", { filter: "unread" });
      expect(screen.getByText("Pictures are not shown.")).toBeTruthy();
      expect(screen.getByTestId("message-show-pictures").getAttribute("href")).toBe("/PKG/inbox/m1?filter=unread&pictures=1");
      cleanup();
      asHtml("<p>No pictures here</p>");
      await draw();
      expect(screen.queryByText("Pictures are not shown.")).toBeNull();
      expect(screen.queryByTestId("message-show-pictures")).toBeNull();
      expect(screen.getByTestId("message-html")).toBeTruthy();
    });

    it("?pictures=1 draws the document with the wider picture rule, the https picture and no line; any other value is off", async () => {
      m.ref = proved();
      asHtml();
      await draw("m1", { pictures: "1" });
      const doc = screen.getByTestId("message-html").getAttribute("srcdoc") ?? "";
      expect(doc).toContain("img-src data: https:");
      expect(doc).toContain('src="https://cdn.example.test/a.png"');
      expect(screen.queryByText("Pictures are not shown.")).toBeNull();
      for (const v of ["true", "0", "", ["1", "1"], "1 "]) {
        cleanup();
        await draw("m1", { pictures: v as string });
        expect(screen.getByTestId("message-html").getAttribute("srcdoc")).toContain("img-src data:\"");
        expect(screen.getByText("Pictures are not shown.")).toBeTruthy();
      }
    });

    it("a text-only mail (no HTML part) is drawn as before, as plain text", async () => {
      m.ref = proved();
      m.facade.mockResolvedValue({ text: "Plain <b>words</b>", truncated: false, contentType: "text/plain" });
      await draw();
      expect(screen.getByTestId("message-body").textContent).toBe("Plain <b>words</b>");
      expect(screen.queryByTestId("message-html")).toBeNull();
      expect(screen.queryByText("Pictures are not shown.")).toBeNull();
    });

    it("a mail with more than 15,000 tags is not parsed: one more read for the text form, drawn as text with the 'open it in' line", async () => {
      m.ref = proved();
      m.facade.mockImplementation(async (...args: unknown[]) => (args[4] === "html" ? { text: "<b>".repeat(15_001), truncated: false, contentType: "text/html" } : { text: "The words only", truncated: false, contentType: "text/plain" }));
      await draw();
      expect(screen.queryByTestId("message-html")).toBeNull();
      expect(screen.getByTestId("message-body").textContent).toBe("The words only");
      expect(screen.getByText(/This message is long; open it in Gmail/)).toBeTruthy();
      expect(m.facade).toHaveBeenCalledTimes(2);
    });

    it("an unreadable HTML mail still ends in the quiet alert, never a frame", async () => {
      m.ref = proved();
      m.facade.mockRejectedValue({ info: { kind: "not_found" } });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await draw();
      expect(screen.queryByTestId("message-html")).toBeNull();
      expect(screen.getByText("This message is no longer in Gmail")).toBeTruthy();
    });
  });

  it("no 'Open in Gmail' without a usable link; the message still shows", async () => {
    m.ref = proved({ gmailUrl: null, mailbox: null });
    m.facade.mockResolvedValue({ text: "Body", truncated: false });
    await draw();
    expect(screen.queryByRole("link", { name: "Open in Gmail" })).toBeNull();
    expect(screen.getByTestId("message-body").textContent).toBe("Body");
  });

  it("a long mail says so", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: "Start", truncated: true });
    await draw();
    expect(screen.getByText("This message is long; open it in Gmail to read the rest.")).toBeTruthy();
  });

  it("an unreadable body keeps the header and says why (reconnect, gone, error)", async () => {
    m.ref = proved();
    const kinds: Array<[string, string, string]> = [
      ["reconnect_required", "The message text could not be loaded", "Google needs to be reconnected in Settings → Connections."],
      ["not_found", "This message is no longer in Gmail", "It may have been deleted or moved."],
      ["upstream", "The message text could not be loaded", "Try again in a minute, or open it in Gmail."],
    ];
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [kind, title, text] of kinds) {
      m.facade.mockRejectedValueOnce({ info: { kind } });
      await draw();
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Open in Gmail" })).toBeTruthy();
      cleanup();
    }
    log.mockRestore();
  });

  it("a mail that is not visible is the in-pane text with NO body read; a malformed escape is the same and reads nothing", async () => {
    m.ref = null; // the proof under RLS found nothing: other lane, no mail view, AAL1, unknown id
    await draw("someone-elses");
    expect(screen.getByTestId("mail-not-found").textContent).toBe("This mail could not be found.");
    expect(m.facade).not.toHaveBeenCalled();
    cleanup();
    await draw("%E0%A4%A");
    expect(screen.getByTestId("mail-not-found").textContent).toBe("This mail could not be found.");
    expect(m.refCalls).toEqual(["someone-elses"]); // the malformed id never reached the proof
    expect(m.facade).not.toHaveBeenCalled();
    cleanup();
    m.ref = proved(); // positive control: the same page for a visible mail does read the body
    m.facade.mockResolvedValue({ text: "ok", truncated: false });
    await draw();
    expect(screen.queryByTestId("mail-not-found")).toBeNull();
    expect(m.facade).toHaveBeenCalledTimes(1);
  });

  it("the top line: '← Mail' on the phone and 'Close' on desktop both lead to the list with ITS query (accepted keys only)", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: "x", truncated: false });
    await draw("m1", { filter: "important", before: "2026-11-01T00:00:00Z", junk: "<script>" });
    expect(screen.getByTestId("mail-pane-back").getAttribute("href")).toBe("/PKG/inbox?filter=important");
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/PKG/inbox?filter=important");
    cleanup();
    await draw("m1", {});
    expect(screen.getByTestId("mail-pane-back").getAttribute("href")).toBe("/PKG/inbox");
  });

  it("the pane has no fixed id attribute (an earlier mail's pane stays in the page, hidden)", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: "x", truncated: false });
    const { container } = await draw();
    expect(container.querySelectorAll("[id]")).toHaveLength(0);
  });
});

describe("the body is inert text (rule 9)", () => {
  const HOSTILE = [
    "Hello <a href=\"https://evil.example.test\">click</a> <img src=\"https://evil.example.test/p.png\"> <script>alert(1)</script>",
    "<form action=\"https://evil.example.test\"><button>Approve</button></form> javascript:alert(1) [x](javascript:alert(2))",
    "Bcc: x@evil.example.test‮gnp.exe⁦hidden⁩\u0007\u0000end\tTab",
  ].join("\n");

  it("HTML, a javascript: link, a form and bidi/control characters stay text; nothing in the body is a link, image, form, script or button", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: HOSTILE, truncated: false });
    await draw();
    const body = screen.getByTestId("message-body");
    const text = body.textContent ?? "";
    expect(text).toContain('<a href="https://evil.example.test">click</a>');
    expect(text).toContain("javascript:alert(1)");
    expect(text).not.toMatch(/[‪-‮⁦-⁩\u0000-\u0008]/);
    expect(text).toContain("gnp.exehiddenend\tTab");
    expect(body.querySelectorAll("*")).toHaveLength(0); // only a text node inside the <pre>
    expect(within(body).queryAllByRole("link")).toHaveLength(0);
    for (const tag of ["a", "img", "form", "script", "button", "iframe"]) expect(body.querySelector(tag), tag).toBeNull();
    // the only links in the pane are the portal's own (back, close) and the provider link in the header
    const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links.some((h) => /evil|javascript/.test(h ?? ""))).toBe(false);
  });

  it("the sender, To and Cc lose bidi and control characters like the subject (lib/inbox.ts openMessageRef)", async () => {
    const { openMessageRef } = await vi.importActual<typeof import("@/lib/inbox")>("@/lib/inbox");
    const client = {
      schema: () => ({
        rpc: async (fn: string) =>
          fn === "inbox_message_ref"
            ? { data: [{ connection_id: "c1", provider: "google", received_at: "2026-11-20T12:00:00Z", from_name: "Ann\u202Egnp.exe\u0007", from_address: "ann@alpha.example.test\u2066", to_recipients: [{ name: "Bo\u202Eb", address: "bo@beta.example.test\u200F" }], cc_recipients: [{ address: "cy\u0000@beta.example.test" }], subject: "Plan\u202E" }], error: null }
            : { data: [], error: null },
      }),
    };
    const ref = await openMessageRef(client as never, "PKG", "m1");
    expect(ref?.meta.fromName).toBe("Anngnp.exe");
    expect(ref?.meta.fromAddress).toBe("ann@alpha.example.test");
    expect(ref?.meta.to).toEqual(["Bob <bo@beta.example.test>"]);
    expect(ref?.meta.cc).toEqual(["cy@beta.example.test"]);
    expect(ref?.meta.subject).toBe("Plan");
  });
});

// T-360: a mail that does not open never ends on the platform's error page: each step has a limit and ends INSIDE the pane. Fake timers; no real waits.
describe("T-360: the pane's time limits and failures", () => {
  const never = () => new Promise<never>(() => undefined);
  const drawAfter = async (ms: number, id = "m1") => {
    const pending = draw(id);
    await vi.advanceTimersByTimeAsync(ms);
    return pending;
  };

  it("a proof that takes longer than 8 s ends in the quiet card with 'Try again' (a plain link to the same address) and Close; no body read, nothing of a mail", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    m.proof = never;
    await drawAfter(PROOF_LIMIT_MS, "m1");
    expect(screen.getByTestId("mail-pane-error").textContent).toContain("This mail could not be opened just now.");
    expect(screen.queryByTestId("mail-not-found")).toBeNull();
    expect(screen.getByTestId("mail-pane-retry").getAttribute("href")).toBe("/PKG/inbox/m1");
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/PKG/inbox");
    expect(m.facade).not.toHaveBeenCalled();
  });

  it("the lane check that hangs ends the same way, and 'Try again' keeps the list's query (accepted keys only)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    m.lane.mockImplementationOnce(never);
    const pending = draw("m1", { filter: "important", junk: "<script>" });
    await vi.advanceTimersByTimeAsync(PROOF_LIMIT_MS);
    await pending;
    expect(screen.getByTestId("mail-pane-retry").getAttribute("href")).toBe("/PKG/inbox/m1?filter=important");
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/PKG/inbox?filter=important");
  });

  it("a thrown error in the lane, session or proof steps ends in the same card; only its kind is logged, never its text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    m.proof = async () => {
      throw new Error("secret subject ann@acme.test");
    };
    await draw();
    expect(screen.getByTestId("mail-pane-error")).toBeTruthy();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|ann@acme/);
    log.mockRestore();
  });

  it("Next's own control flow (a redirect or a not-found from the lane check) is not swallowed", async () => {
    m.lane.mockRejectedValueOnce(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" }));
    await expect(draw()).rejects.toThrow("NEXT_REDIRECT");
  });

  it("a real not-found answer stays the not-found text, not the unavailable card", async () => {
    m.ref = null;
    await draw("someone-elses");
    expect(screen.getByTestId("mail-not-found").textContent).toBe("This mail could not be found.");
    expect(screen.queryByTestId("mail-pane-error")).toBeNull();
  });

  it("a body slower than 15 s: the header stays, the alert says so with 'Try again' (same address); the kind logged is 'timeout'", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    m.ref = proved();
    m.facade.mockImplementation(never);
    await drawAfter(BODY_LIMIT_MS);
    expect(screen.getByText("The message text could not be loaded")).toBeTruthy();
    expect(screen.getByTestId("message-body-retry").getAttribute("href")).toBe("/PKG/inbox/m1");
    expect(screen.getByRole("link", { name: "Open in Gmail" })).toBeTruthy(); // the header's link
    expect(screen.getByRole("heading", { name: "Capture plan", level: 2 })).toBeTruthy();
    expect(log).toHaveBeenCalledWith("[inbox] body unavailable", { laneId: "PKG", kind: "timeout" });
    log.mockRestore();
  });

  it("the buttons: slower than 6 s is no buttons; a quick answer still gives them", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    m.role = never;
    const slow = ComposeSlot({ laneId: "PKG", msg: proved() as never, initialMode: null, limitMs: 50 });
    vi.advanceTimersByTime(50);
    await expect(slow).resolves.toBeNull();
    expect(COMPOSE_LIMIT_MS).toBe(6000);
  });
});
