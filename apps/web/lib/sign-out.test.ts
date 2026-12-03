// @vitest-environment jsdom
// T-349 review: sign-out clears the tab's drafts and the mail pane's notes, ends the session on the server FIRST, then leaves by a full load of /sign-in; a failure does not navigate.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { endSessionAndLeave } from "./sign-out";
import { listPrevIs, noteListPrev } from "./inbox-links";
import { mailComposeDrafts } from "./mail-compose-drafts";

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("endSessionAndLeave", () => {
  it("removes every mail-pane note (all lanes) and keeps unrelated keys it does not own, then ends the session, then leaves", async () => {
    window.sessionStorage.setItem("mail-pane:list-prev:PKG", "/PKG/inbox/a"); // a key an older version wrote
    noteListPrev("NC", "/NC/inbox/b");
    window.sessionStorage.setItem("unrelated", "x");
    const order: string[] = [];
    const action = vi.fn(async () => {
      order.push("action");
      expect(window.sessionStorage.getItem("mail-pane:list-prev:PKG")).toBeNull();
      expect(listPrevIs("NC", "/NC/inbox/b")).toBe(false);
    });
    const leave = vi.fn(() => order.push("leave"));
    await endSessionAndLeave(action, new FormData(), leave);
    expect(order).toEqual(["action", "leave"]);
    expect(leave).toHaveBeenCalledWith("/sign-in");
    
    expect(window.sessionStorage.getItem("unrelated")).toBe("x");
  });
  it("T-350: the Mail composer's kept text (every lane, user, message and mode) is removed at sign-out before the session ends", async () => {
    mailComposeDrafts.write("PKG", "u1", "m1:reply", { to: "a@b.example.test", cc: "", body: "unsent one", serverVersion: "none" });
    mailComposeDrafts.write("NC", "u1", "a=b:reply_all", { to: "a@b.example.test", cc: "", body: "unsent two", serverVersion: "none" });
    window.sessionStorage.setItem("unrelated", "x");
    const action = vi.fn(async () => {
      expect(Object.keys(window.sessionStorage).filter((k) => k.includes("mail-compose"))).toEqual([]);
    });
    await endSessionAndLeave(action, new FormData(), vi.fn());
    expect(action).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem("unrelated")).toBe("x");
  });
  it("a failed sign-out throws and does not navigate", async () => {
    const leave = vi.fn();
    await expect(endSessionAndLeave(async () => { throw new Error("down"); }, new FormData(), leave)).rejects.toThrow("down");
    expect(leave).not.toHaveBeenCalled();
  });
});
