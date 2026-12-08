// @vitest-environment jsdom
// T-384: the code step of sign-in. A pasted code with spaces is accepted, the form sends itself at the sixth digit,
// one check at a time, a short code gets a sentence instead of a dead button, and a refused code empties the field.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CodeForm, SubmitButton } from "./code-form";

// React holds every form's pending state until ALL running form actions have ended, so each test ends its own.
const open: (() => void)[] = [];
afterEach(async () => {
  await act(async () => {
    open.splice(0).forEach((finish) => finish());
    await new Promise((r) => setTimeout(r, 0));
  });
  cleanup();
});

type Held = { codes: string[]; hidden: (string | null)[]; finish: () => void };
function held(): Held & { action: (fd: FormData) => Promise<void> } {
  const h: Held & { action: (fd: FormData) => Promise<void> } = {
    codes: [],
    hidden: [],
    finish: () => {},
    action: (fd) => {
      h.codes.push(String(fd.get("code")));
      h.hidden.push(fd.get("factorId") as string | null);
      return new Promise<void>((resolve) => {
        h.finish = resolve;
        open.push(resolve);
      });
    },
  };
  return h;
}
const draw = (h: { action: (fd: FormData) => Promise<void> }, error?: string) =>
  render(<CodeForm action={h.action} label="Code" submitLabel="Sign in" pendingLabel="Signing in…" error={error} hidden={{ factorId: "f-1" }} />);
const type = (value: string) => fireEvent.input(screen.getByLabelText("Code"), { target: { value } });

describe("CodeForm", () => {
  it("has no length or pattern trap on the field", () => {
    draw(held());
    const input = screen.getByLabelText("Code");
    expect(input.getAttribute("maxlength")).toBeNull();
    expect(input.getAttribute("pattern")).toBeNull();
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("inputmode")).toBe("numeric");
  });

  it("keeps the digits of a pasted code and sends the form by itself, once, with the hidden fields", async () => {
    const h = held();
    draw(h);
    type(" 123 456\n");
    await waitFor(() => expect(h.codes).toEqual(["123456"]));
    expect(h.hidden).toEqual(["f-1"]);
    expect((screen.getByLabelText("Code") as HTMLInputElement).value).toBe("123456");
    const button = await screen.findByRole("button", { name: "Signing in…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    // A second autofill event and a click while the check runs send nothing.
    type("123456");
    fireEvent.submit(screen.getByLabelText("Code").closest("form") as HTMLFormElement);
    expect(h.codes).toEqual(["123456"]);
  });

  it("does not send before the sixth digit", () => {
    const h = held();
    draw(h);
    type("12345");
    expect(h.codes).toEqual([]);
    expect((screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("answers a click on a short code with a sentence, and takes it away on the next keystroke", () => {
    const h = held();
    draw(h);
    type("123");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(h.codes).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe("Enter the 6-digit code.");
    type("1234");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the server's refusal, and after a refused code the field is empty and can be used again", async () => {
    const h = held();
    const view = draw(h);
    // Inside an async act, so that the end of the check is seen by the test renderer.
    await act(async () => {
      type("000000");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(h.codes).toEqual(["000000"]);
    const finishFirst = h.finish;
    await act(async () => {
      finishFirst();
      await new Promise((r) => setTimeout(r, 0));
    });
    await screen.findByRole("button", { name: "Sign in" });
    // The server's answer (the page drawn again with the refusal) arrives with the end of the check.
    view.rerender(<CodeForm action={h.action} label="Code" submitLabel="Sign in" pendingLabel="Signing in…" error="That code is wrong." hidden={{ factorId: "f-1" }} />);
    expect((screen.getByLabelText("Code") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("alert").textContent).toBe("That code is wrong.");
    type("654321");
    await waitFor(() => expect(h.codes).toEqual(["000000", "654321"]));
  });
});

describe("SubmitButton", () => {
  it("says what is happening and cannot be pressed twice while the form is sent", async () => {
    const action = vi.fn(() => new Promise<void>((resolve) => void open.push(resolve)));
    render(
      <form action={action}>
        <SubmitButton pendingLabel="Sending…">Email me a code</SubmitButton>
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    const busy = await screen.findByRole("button", { name: "Sending…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(action).toHaveBeenCalledTimes(1);
  });
});
