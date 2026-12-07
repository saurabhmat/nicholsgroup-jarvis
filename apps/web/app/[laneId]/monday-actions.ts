"use server";
// The three actions behind the Monday row of Settings -> Connections (T-378; spec 6.4): connect or replace the token, Check now, local Disconnect. Logic and checks: lib/monday-connection.ts
// (lane shape, same origin, owner or admin_technical at AAL2, the `projects` module, and for a token a fresh authenticator step-up). Fixed sentences only; the token is never returned or logged.
import { headers } from "next/headers";
import { connectMonday, disconnectMonday } from "@nichols/connectors/monday-settings";
import { findMondayConnection, mondayCallStore } from "@nichols/connectors/monday-reader";
import { guards } from "@/lib/guards";
import { createMondayActions, type MondayActionResult } from "@/lib/monday-connection";
import { whoAmI } from "@/lib/monday-who";
import { tasksService } from "@/lib/tasks-service";

async function sameOrigin(): Promise<boolean> {
  const h = await headers();
  const site = h.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = h.get("origin");
  if (origin === null) return true; // a same-origin form post from some browsers carries no Origin; Next itself refuses a mismatching one
  const host = h.get("x-forwarded-host") ?? h.get("host");
  try {
    return host !== null && new URL(origin).host === host;
  } catch {
    return false;
  }
}

const actions = createMondayActions({
  guards,
  connect: async (input) => {
    let n = 0; // the check of the token (`me`) is a Monday call and counts against the daily budget
    try {
      const r = await connectMonday({ ...input, meter: () => void (n += 1) });
      return { userName: r.userName, accountSlug: r.accountSlug };
    } finally {
      if (n > 0) await mondayCallStore.add(input.laneId, n).catch(() => undefined);
    }
  },
  disconnect: disconnectMonday,
  whoAmI,
  connectionIdOf: async (laneId) => (await findMondayConnection(laneId))?.id ?? null,
  invalidate: (laneId) => tasksService.invalidate(laneId),
  sameOrigin,
  takeCheck: (laneId) => tasksService.takeCheck(laneId),
  dailyHeld: (laneId) => tasksService.dailyHeld(laneId),
});

export async function connectMondayToken(laneId: string, token: string, replace: boolean): Promise<MondayActionResult> {
  return actions.connect(laneId, token, replace === true);
}
export async function checkMondayNow(laneId: string): Promise<MondayActionResult> {
  return actions.check(laneId);
}
export async function disconnectMondayToken(laneId: string, connectionId: string): Promise<MondayActionResult> {
  return actions.disconnect(laneId, connectionId);
}
