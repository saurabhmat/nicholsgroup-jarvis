"use client";
// The code step of sign-in (T-384): one field for a 6-digit code and its button, used for the emailed code and for
// the authenticator code. What it adds to a plain form:
//   - a pasted code may carry spaces, a hyphen or a line break: only its digits are kept (the old field cut the
//     paste at six characters and then refused it without a word);
//   - the form sends itself at the sixth digit, and the button says what is happening while the server checks;
//   - one check at a time: a second click or a second autofill event sends nothing;
//   - after a refused code the field is emptied and focused again.
// The field is uncontrolled on purpose: digits typed before the page is interactive are kept, and without
// JavaScript the form still posts to the same server action, which cleans the code itself.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Alert, AlertDescription, Button, Input, Label, type ButtonProps } from "@nichols/ui";
import { CODE_LENGTH, cleanCode } from "@/lib/sign-in-code";

const noop = () => () => {};

type CodeFormProps = {
  action: (formData: FormData) => void | Promise<void>;
  label: string;
  submitLabel: string;
  pendingLabel: string;
  /** The server's refusal for the last attempt, already a sentence. */
  error?: string;
  /** Hidden fields sent with the code. */
  hidden?: Record<string, string>;
};

export function CodeForm({ action, label, submitLabel, pendingLabel, error, hidden }: CodeFormProps) {
  const [short, setShort] = useState(false);
  const busy = useRef(false);
  // True once the page is interactive (the browser tests wait for it before typing).
  const interactive = useSyncExternalStore(noop, () => true, () => false);
  const message = short ? `Enter the ${CODE_LENGTH}-digit code.` : error;
  return (
    <form
      action={action}
      noValidate
      data-auto={interactive ? "1" : undefined}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        const input = event.currentTarget.elements.namedItem("code");
        const code = input instanceof HTMLInputElement ? cleanCode(input.value) : "";
        if (busy.current) {
          event.preventDefault();
          return;
        }
        if (code.length !== CODE_LENGTH) {
          event.preventDefault();
          setShort(true);
          if (input instanceof HTMLInputElement) input.focus();
          return;
        }
        setShort(false);
        busy.current = true;
      }}
    >
      {message && (
        <Alert variant="alert">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      {Object.entries(hidden ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <CodeField
        label={label}
        submitLabel={submitLabel}
        pendingLabel={pendingLabel}
        invalid={Boolean(message)}
        onSettled={() => {
          busy.current = false;
        }}
        onEdit={() => setShort(false)}
      />
    </form>
  );
}

function CodeField(props: { label: string; submitLabel: string; pendingLabel: string; invalid: boolean; onSettled: () => void; onEdit: () => void }) {
  const { label, submitLabel, pendingLabel, invalid, onSettled, onEdit } = props;
  const { pending } = useFormStatus();
  const input = useRef<HTMLInputElement>(null);
  const wasPending = useRef(false);
  useEffect(() => {
    // The check ended and this page is still here: the code was refused. Start clean.
    if (wasPending.current && !pending) {
      onSettled();
      if (input.current) {
        input.current.value = "";
        input.current.focus();
      }
    }
    wasPending.current = pending;
  }, [pending, onSettled]);
  return (
    <>
      <div className="flex flex-col gap-2">
        <Label htmlFor="code">{label}</Label>
        <Input
          ref={input}
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCorrect="off"
          spellCheck={false}
          required
          autoFocus
          readOnly={pending}
          aria-invalid={invalid ? true : undefined}
          className="text-center font-mono text-lg tracking-[0.4em]"
          onInput={(event) => {
            const el = event.currentTarget;
            const code = cleanCode(el.value);
            if (el.value !== code) el.value = code;
            onEdit();
            if (code.length === CODE_LENGTH && !pending) el.form?.requestSubmit();
          }}
        />
      </div>
      <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </>
  );
}

/** A submit button that shows it is working and cannot be pressed twice. For forms rendered on the server. */
export function SubmitButton({ children, pendingLabel, ...props }: Omit<ButtonProps, "type"> & { pendingLabel: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} aria-busy={pending || undefined} {...props}>
      {pending ? pendingLabel : children}
    </Button>
  );
}
