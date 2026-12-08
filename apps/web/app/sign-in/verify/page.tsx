// Sign-in, step 2 (T-018, T-384): the 6-digit code from the email. Works inside the installed iPhone app (D-6), unlike the
// email link, which opens in Safari. The form sends itself at the sixth digit (components/code-form.tsx).
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@nichols/ui";
import { Suspense } from "react";
import { CodeForm, SubmitButton } from "@/components/code-form";
import { resendCode, verifyCode } from "../actions";

const ERRORS: Record<string, string> = {
  code: "That code is wrong or has expired. Use the newest email, or send a new code.",
  unavailable: "Sign-in is unavailable right now. Try again in a minute.",
  wait: "A code was sent less than a minute ago. Check your inbox and spam folder, then try again.",
};

export default function VerifyPage(props: PageProps<"/sign-in/verify">) {
  return (
    <Suspense fallback={null}>
      <VerifyForm {...props} />
    </Suspense>
  );
}

/** The address the code went to, from this browser's own pending sign-in (shown so a typing mistake is noticed). */
function pendingEmail(raw: string | undefined): string | null {
  try {
    const email = (JSON.parse(raw ?? "{}") as { email?: unknown }).email;
    return typeof email === "string" && email.length > 0 ? email : null;
  } catch {
    return null;
  }
}

async function VerifyForm({ searchParams }: PageProps<"/sign-in/verify">) {
  const email = pendingEmail((await cookies()).get("signin_pending")?.value);
  if (!email) redirect("/sign-in");
  const params = await searchParams;
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;
  const sent = params.sent === "1" && !error;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Enter your code</CardTitle>
          <CardDescription>
            We sent a 6-digit code to <span className="font-medium text-foreground break-all">{email}</span>. It expires in 10 minutes.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {sent && (
            <Alert role="status">
              <AlertDescription>A new code is on its way. Use the newest email: older codes no longer work.</AlertDescription>
            </Alert>
          )}
          <CodeForm action={verifyCode} label="Code" submitLabel="Sign in" pendingLabel="Signing in…" error={error} />
          <form action={resendCode} className="flex flex-col">
            <SubmitButton variant="ghost" pendingLabel="Sending…">
              Send a new code
            </SubmitButton>
          </form>
          <Link href="/sign-in" className="text-center text-small text-muted-foreground underline-offset-4 hover:underline">
            Use a different email
          </Link>
        </CardContent>
      </Card>
    </main>
  );
}
