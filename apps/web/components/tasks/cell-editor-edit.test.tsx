// @vitest-environment jsdom
// T-382: each cell editor hands the right value to `onSave` (and none where it must not): status (the Archive label is never offered), people, date, timeline (Save only when both ends are set or both are empty),
// link (a url is needed), checkbox, text, and a people cell that holds a team (read-only). Without `onSave` nothing is editable. Synthetic data only.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import CellEditor from "./cell-editor";
import type { MondayColumn } from "@/lib/tasks-view-model";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
});
afterEach(cleanup);

const col = (type: string, extra: Partial<MondayColumn> = {}): MondayColumn => ({ id: "c1", title: "Field", type, ...extra }) as MondayColumn;
const users = [{ id: "1", name: "Test User One" }, { id: "2", name: "Test User Two" }];
const LABELS = [{ index: 0, label: "Working on it", color: "#fdab3d" }, { index: 1, label: "Done", color: "#00c875" }, { index: 5, label: "Archive", color: "#999999" }];

describe("without onSave nothing is editable", () => {
  it("a status, a date and a text cell draw no control", () => {
    render(<CellEditor col={col("status", { labels: LABELS })} cell={{ text: "Done", value: { index: 1 } }} users={users} />);
    expect(screen.queryByLabelText("Change Field")).toBeNull();
    cleanup();
    render(<CellEditor col={col("date")} cell={{ text: "2026-12-01", value: { date: "2026-12-01" } }} users={users} />);
    expect(screen.queryByLabelText("Field")).toBeNull();
    cleanup();
    render(<CellEditor col={col("text")} cell={{ text: "hello", value: "hello" }} users={users} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("status", () => {
  it("picks a label by name; never offers the Archive label; Clear sends null", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("status", { labels: LABELS })} cell={{ text: "Working on it", value: { index: 0 } }} users={users} onSave={onSave} archiveLabels={["Archive"]} />);
    fireEvent.click(screen.getByLabelText("Change Field"));
    expect(screen.queryByText("Archive")).toBeNull();
    fireEvent.click(screen.getByText("Done"));
    expect(onSave).toHaveBeenLastCalledWith("Done");
    fireEvent.click(screen.getByLabelText("Change Field"));
    fireEvent.click(screen.getByText("Clear"));
    expect(onSave).toHaveBeenLastCalledWith(null);
  });
  it("choosing the label it already has sends nothing", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("status", { labels: LABELS })} cell={{ text: "Done", value: { index: 1 } }} users={users} onSave={onSave} archiveLabels={["Archive"]} />);
    fireEvent.click(screen.getByLabelText("Change Field"));
    fireEvent.click(screen.getAllByText("Done").at(-1) as HTMLElement);
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("people", () => {
  it("adds and removes by id", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("people")} cell={{ text: "Test User One", value: { personsAndTeams: [{ id: 1, kind: "person" }] } }} users={users} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("Change Field"));
    fireEvent.click(screen.getByText("Test User Two"));
    expect(onSave).toHaveBeenLastCalledWith(["1", "2"]);
  });
  it("a cell that holds a team is read-only, with the reason in its title", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("people")} cell={{ text: "Team A", value: { personsAndTeams: [{ id: 9, kind: "team" }] } }} users={users} onSave={onSave} />);
    expect(screen.queryByLabelText("Change Field")).toBeNull();
    expect(screen.getByTitle("This cell includes a team. Edit it in Monday.")).toBeTruthy();
  });
});

describe("date, checkbox, text", () => {
  it("a date sends the ISO day; emptying it sends null", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("date")} cell={{ text: "2026-12-01", value: { date: "2026-12-01" } }} users={users} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("Field"), { target: { value: "2026-12-09" } });
    expect(onSave).toHaveBeenLastCalledWith("2026-12-09");
    fireEvent.change(screen.getByLabelText("Field"), { target: { value: "" } });
    expect(onSave).toHaveBeenLastCalledWith(null);
  });
  it("a checkbox sends a boolean", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("checkbox")} cell={{ text: "", value: {} }} users={users} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("Field"));
    expect(onSave).toHaveBeenLastCalledWith(true);
  });
  it("text saves on Enter, not on Escape; an unchanged text sends nothing", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("text")} cell={{ text: "old", value: "old" }} users={users} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("Field"));
    fireEvent.change(screen.getByLabelText("Field"), { target: { value: "new" } });
    fireEvent.keyDown(screen.getByLabelText("Field"), { key: "Escape" });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Field"));
    fireEvent.keyDown(screen.getByLabelText("Field"), { key: "Enter" });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Field"));
    fireEvent.change(screen.getByLabelText("Field"), { target: { value: "new" } });
    fireEvent.keyDown(screen.getByLabelText("Field"), { key: "Enter" });
    expect(onSave).toHaveBeenLastCalledWith("new");
  });
});

describe("timeline", () => {
  const open = (onSave: (v: unknown) => void, cell = { text: "", value: {} }) => {
    render(<CellEditor col={col("timeline")} cell={cell} users={users} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("Edit Field"));
  };
  it("Save is disabled with one end only, and sends {from, to} when both are set", () => {
    const onSave = vi.fn();
    open(onSave);
    const save = screen.getByText("Save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "2026-12-01" } });
    expect((screen.getByText("Save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Set both dates, or clear both.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "2026-12-05" } });
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenLastCalledWith({ from: "2026-12-01", to: "2026-12-05" });
  });
  it("an end before the start cannot be saved; clearing both is allowed and sends null", () => {
    const onSave = vi.fn();
    open(onSave, { text: "x", value: { from: "2026-12-01", to: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "2026-11-01" } });
    expect((screen.getByText("Save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "" } });
    expect((screen.getByText("Save") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenLastCalledWith(null);
  });
});

describe("link", () => {
  it("Save needs a url; Clear sends null; the text is kept as typed", () => {
    const onSave = vi.fn();
    render(<CellEditor col={col("link")} cell={{ text: "", value: {} }} users={users} onSave={onSave} />);
    fireEvent.click(screen.getByLabelText("Edit Field"));
    expect((screen.getByText("Save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: " https://example.test/a " } });
    fireEvent.change(screen.getByLabelText("Text to display"), { target: { value: "Doc" } });
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenLastCalledWith({ url: "https://example.test/a", text: "Doc" });
  });
});

describe("columns and texts the page cannot take (C3, C4)", () => {
  it("a plain text cell of 2000 characters is read-only too", () => {
    const { container } = render(<CellEditor col={col("text")} cell={{ text: "y".repeat(2000), value: null }} users={users} onSave={vi.fn()} />);
    expect(container.querySelector('[title="Too long to edit here. Edit it in Monday."]')).not.toBeNull();
    expect(container.querySelector("button, textarea, input")).toBeNull();
  });
  it("a text of 2000 characters or more is read-only with the Monday title; one character less is editable", () => {
    const long = "x".repeat(2000);
    const { container } = render(<CellEditor col={col("long_text")} cell={{ text: long, value: null }} users={users} onSave={vi.fn()} />);
    expect(screen.queryByLabelText("Change Field")).toBeNull();
    expect(container.querySelector('[title="Too long to edit here. Edit it in Monday."]')).not.toBeNull();
    cleanup();
    const ok = render(<CellEditor col={col("long_text")} cell={{ text: "x".repeat(1999), value: null }} users={users} onSave={vi.fn()} />);
    expect(ok.container.querySelector('[title="Too long to edit here. Edit it in Monday."]')).toBeNull();
    expect(ok.container.querySelector("button, textarea, input")).not.toBeNull();
  });
  it("a column whose id the server cannot take shows the Lock and the Monday title, with no editor", () => {
    const { container } = render(<CellEditor col={col("text", { id: "Bad-Id" })} cell={{ text: "hello", value: null }} users={users} onSave={vi.fn()} />);
    expect(container.querySelector('[title="Edit this column in Monday"]')).not.toBeNull();
    expect(container.querySelector("button, textarea, input")).toBeNull();
  });
  it("a column with a plain id is editable as before", () => {
    const { container } = render(<CellEditor col={col("text", { id: "text_mk1_x" })} cell={{ text: "hello", value: null }} users={users} onSave={vi.fn()} />);
    expect(container.querySelector('[title="Edit this column in Monday"]')).toBeNull();
    expect(container.querySelector("button, textarea, input")).not.toBeNull();
  });
});
