"use server";
// Sign-in server actions (T-018). The address being signed in is kept in a short-lived httpOnly cookie between the
// two steps, so it never appears in a URL or the browser history.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { safeNextPath } from "@nichols/core/auth";
import { getServerEnv } from "@nichols/core/env/server";
import { auth } from "@/lib/guards";
import { mfaPath } from "@/lib/mfa-path";
import { RESEND_WAIT_S, cleanCode } from "@/lib/sign-in-code";

const PENDING = "signin_pending";
/** Wrong codes allowed per emailed code before a new one is required (T-018 review M2). */
const MAX_ATTEMPTS = 5;

type Pending = { email: string; next: string; attempts: number; sentAt: number };

async function setPending(value: Pending) {
  (await cookies()).set(PENDING, JSON.stringify(value), {
    httpOnly: true,
    secure: getServerEnv().APP_ENV !== "local",
    sameSite: "lax",
    path: "/sign-in",
    maxAge: 10 * 60, // the code's lifetime (otp_expiry)
  });
}

/** The pending sign-in of this browser, or null when there is none (never started, or the 10 minutes are over). */
async function readPending(): Promise<Pending | null> {
  let raw: { email?: unknown; next?: unknown; attempts?: unknown; sentAt?: unknown } = {};
  try {
    raw = JSON.parse((await cookies()).get(PENDING)?.value ?? "{}") as typeof raw;
  } catch {
    /* treated as missing */
  }
  if (typeof raw.email !== "string") return null;
  return {
    email: raw.email,
    next: safeNextPath(raw.next),
    attempts: typeof raw.attempts === "number" ? raw.attempts : 0,
    sentAt: typeof raw.sentAt === "number" ? raw.sentAt : 0,
  };
}

/** True while the auth service would not email this address another code yet (it answers such a request like a success, so the person would wait for nothing). */
function justSent(pending: Pending, email: string): boolean {
  if (pending.email !== email) return false;
  const age = Date.now() - pending.sentAt;
  return age >= 0 && age < RESEND_WAIT_S * 1000;
}

export async function sendCode(formData: FormData) {
  const email = String(formData.get("email") ?? "");
  const next = safeNextPath(formData.get("next"));
  // A second click, or the same address again within the minute: the first code is still the valid one.
  const pending = await readPending();
  if (pending && justSent(pending, email.trim().toLowerCase())) {
    await setPending({ ...pending, next });
    redirect("/sign-in/verify");
  }
  try {
    await (await auth()).sendSignInCode(email);
  } catch (e) {
    redirect(`/sign-in?error=${e instanceof Error && e.name === "AuthError" ? "email" : "unavailable"}`);
  }
  await setPending({ email: email.trim().toLowerCase(), next, attempts: 0, sentAt: Date.now() });
  redirect("/sign-in/verify");
}

/** Emails a new code to the address of the pending sign-in ("Send a new code" on the code page). At most one a minute. */
export async function resendCode() {
  const pending = await readPending();
  if (!pending) redirect("/sign-in?error=expired");
  if (justSent(pending, pending.email)) redirect("/sign-in/verify?error=wait");
  try {
    await (await auth()).sendSignInCode(pending.email);
  } catch {
    redirect("/sign-in/verify?error=unavailable");
  }
  await setPending({ ...pending, attempts: 0, sentAt: Date.now() });
  redirect("/sign-in/verify?sent=1");
}

export async function verifyCode(formData: FormData) {
  const store = await cookies();
  const pending = await readPending();
  // The 10 minutes are over (or the page was open in another browser): say so instead of a silent return.
  if (!pending) redirect("/sign-in?error=expired");
  let ok = false;
  try {
    ok = await (await auth()).verifySignInCode(pending.email, cleanCode(formData.get("code")));
  } catch {
    redirect("/sign-in/verify?error=unavailable");
  }
  if (!ok) {
    const attempts = pending.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      store.delete({ name: PENDING, path: "/sign-in" });
      redirect("/sign-in?error=attempts");
    }
    await setPending({ ...pending, attempts });
    redirect("/sign-in/verify?error=code");
  }
  store.delete({ name: PENDING, path: "/sign-in" });
  // Every user has MFA (D-6), so the email code always ends at AAL1: go straight to the two-factor step. Redirecting to
  // the next page and letting the proxy bounce it to /mfa renders /mfa under the old URL (client navigation after a
  // server-action redirect does not follow the proxy's redirect in the address bar).
  redirect(mfaPath(pending.next));
}

/** Ends the session on the server and returns; it throws if that failed. It does not redirect: the browser leaves by a full page load of /sign-in (lib/sign-out.ts), so no earlier page stays in the tab. */
export async function signOut(): Promise<void> {
  await (await auth()).signOut();
}
