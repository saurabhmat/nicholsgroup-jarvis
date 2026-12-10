"use server";
// The one action behind the card "This company's Microsoft apps" (T-403): enter or replace the client secret of the company's own mail or Teams app. Logic and checks: lib/microsoft-own-apps.ts (lane shape,
// same origin, owner or admin_technical at AAL2, a fresh authenticator step-up, the shape of the value, the company's settings naming that app). Fixed sentences only; the secret is never returned or logged.
import { headers } from "next/headers";
import { guards } from "@/lib/guards";
import { createOwnAppActions, type OwnAppActionResult } from "@/lib/microsoft-own-apps";
import { ownAppActionDeps } from "@/lib/microsoft-own-apps-wiring";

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

const actions = createOwnAppActions(ownAppActionDeps(guards, sameOrigin));

export async function saveMicrosoftAppSecret(laneId: string, kind: string, secret: string): Promise<OwnAppActionResult> {
  return actions.save(laneId, kind, secret);
}
