// The map connection id -> Signal account, per company, on the volume (`<relayDir>/accounts.json`, mode 0600). The full
// number is kept here and nowhere else; it never leaves the bridge (spec 4.2 (e), 6.1).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, writeFileDurable } from "./files";

export type AccountEntry = {
  lane: string;
  /** what signal-cli's `account` parameter gets: the number, or the account id for an account without a number */
  account: string;
  aci: string;
  number: string | null;
  linked_at: string;
  /** set when the relay found the account unlinked (spec 6.2); null while it is fine */
  unlinked_at: string | null;
};

const isEntry = (v: unknown): v is AccountEntry => {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o["lane"] === "string" &&
    typeof o["account"] === "string" &&
    typeof o["aci"] === "string" &&
    (o["number"] === null || typeof o["number"] === "string") &&
    typeof o["linked_at"] === "string" &&
    (o["unlinked_at"] === null || typeof o["unlinked_at"] === "string")
  );
};

export class AccountsFileError extends Error {
  readonly code = "accounts_file_corrupt";
  constructor() {
    super("accounts_file_corrupt");
    this.name = "AccountsFileError";
  }
}

export class AccountMap {
  private readonly path: string;
  private readonly entries = new Map<string, AccountEntry>();

  constructor(private readonly dir: string) {
    this.path = join(dir, "accounts.json");
  }

  /** A missing file is an empty map; a file that does not parse is an error (never silently an empty map). */
  load(): void {
    ensureDir(this.dir);
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new AccountsFileError();
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AccountsFileError();
    }
    const connections = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["connections"] : undefined;
    if (typeof connections !== "object" || connections === null) throw new AccountsFileError();
    for (const [id, entry] of Object.entries(connections)) {
      if (!isEntry(entry)) throw new AccountsFileError();
      this.entries.set(id, entry);
    }
  }

  private save(): void {
    writeFileDurable(this.path, JSON.stringify({ connections: Object.fromEntries(this.entries) }));
  }

  get(connectionId: string): AccountEntry | undefined {
    return this.entries.get(connectionId);
  }
  findByAci(aci: string): string | undefined {
    for (const [id, e] of this.entries) if (e.aci === aci) return id;
    return undefined;
  }
  all(): [string, AccountEntry][] {
    return [...this.entries];
  }
  forLane(lane: string): [string, AccountEntry][] {
    return [...this.entries].filter(([, e]) => e.lane === lane);
  }
  set(connectionId: string, entry: AccountEntry): void {
    this.entries.set(connectionId, entry);
    this.save();
  }
  remove(connectionId: string): void {
    if (this.entries.delete(connectionId)) this.save();
  }
  setUnlinked(connectionId: string, at: string | null): void {
    const e = this.entries.get(connectionId);
    if (!e) return;
    this.entries.set(connectionId, { ...e, unlinked_at: at });
    this.save();
  }
}
