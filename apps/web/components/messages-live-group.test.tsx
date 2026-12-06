// @vitest-environment jsdom
// T-375 review fix: the live provider in the group Teams pane. `expectLists` with nothing reported means it never posts "seen" (the group list does not report which lists it read), and the pane's provider is not mounted again by a chat
// click of the same company. Without `expectLists` (the old default) the first answer marks every account seen: shown here so the spy is known to see it. Fakes only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/group/messages", useSearchParams: () => new URLSearchParams("") }));
import { MessagesLiveProvider } from "./messages-live";

const urls: string[] = [];
const server = () =>
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    urls.push(`${init?.method ?? "GET"} ${String(url)}`);
    return new Response(JSON.stringify({ live: true, liveUntil: null, dot: true, lastNoticeAt: null }), { status: 200, headers: { "content-type": "application/json" } });
  }));
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); urls.length = 0; });

describe("MessagesLiveProvider in the group pane", () => {
  it("expectLists with nothing reported posts no seen, and a second chat of the same company does not start it again", async () => {
    server();
    const view = (chat: string) => <MessagesLiveProvider key="AA" laneId="AA" expectLists><i data-chat={chat} /></MessagesLiveProvider>;
    const r = render(view("c1"));
    await settle();
    expect(urls).toEqual(["GET /api/lanes/AA/messages/activity"]);
    r.rerender(view("c2")); // another chat of the same company: the same provider
    await settle();
    expect(urls).toEqual(["GET /api/lanes/AA/messages/activity"]);
    expect(urls.some((u) => u.startsWith("POST"))).toBe(false);
  });

  it("without expectLists the first answer posts seen for every account (the spy sees it)", async () => {
    server();
    render(<MessagesLiveProvider laneId="AA"><i /></MessagesLiveProvider>);
    await settle();
    expect(urls.filter((u) => u.startsWith("POST"))).toEqual(["POST /api/lanes/AA/messages/activity"]);
  });
});
