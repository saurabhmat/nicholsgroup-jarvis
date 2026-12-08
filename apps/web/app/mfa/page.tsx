// Two-factor step (T-019, D-6): enrol an authenticator app once (QR code or secret), then enter its 6-digit code at
// every sign-in. Functional layout on the provisional tokens; restyled with the signed-off designs (D-20).
import { CodeForm } from "@/components/code-form";
import { SignOutForm } from "@/components/sign-out-form";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@nichols/ui";
import { AuthError, safeNextPath } from "@nichols/core/auth";
import { guards, mfa } from "@/lib/guards";
import { landingPath } from "@/lib/landing";
import { signOut } from "../sign-in/actions";
import { verifyTotp } from "./actions";
import { EnrollForm } from "./enroll-form";

const ERRORS: Record<string, string> = {
  code: "That code is wrong. Use the current code from your authenticator app.",
  locked: "Too many wrong codes. Try again in 15 minutes.",
  unavailable: "Verification is unavailable right now. Try again in a minute.",
};

export default function MfaPage(props: PageProps<"/mfa">) {
  return (
    <Suspense fallback={null}>
      <MfaStep {...props} />
    </Suspense>
  );
}

async function MfaStep({ searchParams }: PageProps<"/mfa">) {
  await connection(); // per request, never prerendered (T-019 review L2)
  try {
    await (await guards()).requireSession({ allowAal1: true });
  } catch (e) {
    if (e instanceof AuthError) redirect("/sign-in");
    throw e;
  }
  const params = await searchParams;
  const next = safeNextPath(params.next);
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;
  const actions = await mfa();
  const status = await actions.status();
  // Step-up (T-020): `reauth=1` asks an AAL2 user for a fresh code before a sensitive action.
  const reauth = params.reauth === "1" && status.aal === "aal2" && status.verifiedFactorId !== null;
  if (status.aal === "aal2" && !reauth) redirect(await landingPath(next));

  const enrolling = status.verifiedFactorId === null;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            {enrolling ? "Set up two-factor authentication" : reauth ? "Confirm it's you" : "Enter your authenticator code"}
          </CardTitle>
          <CardDescription>
            {enrolling
              ? "Scan this QR code with an authenticator app (for example Apple Passwords, Google Authenticator or 1Password), then enter the 6-digit code it shows."
              : "Open your authenticator app and enter the current 6-digit code."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {enrolling ? (
            <EnrollForm next={next} />
          ) : (
            <CodeForm
              action={verifyTotp}
              label="Authenticator code"
              submitLabel="Verify"
              pendingLabel="Verifying…"
              error={error}
              hidden={{ factorId: status.verifiedFactorId ?? "", next, ...(reauth ? { reauth: "1" } : {}) }}
            />
          )}
          <SignOutForm action={signOut}>
            <Button type="submit" variant="ghost" className="w-full">
              Sign out
            </Button>
          </SignOutForm>
        </CardContent>
      </Card>
    </main>
  );
}
