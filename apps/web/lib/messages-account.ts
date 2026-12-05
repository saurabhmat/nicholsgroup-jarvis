// T-364: the Teams account filter in the address (`?account=<connection id>`): a NAME, never a permission. It is accepted only when it is one of the person's own accounts in this company (ids the server computed); anything else
// (unknown, another person's, malformed, repeated) is ignored. Plain module (no directive).
import { isConnId } from "./teams-accounts";

export function accountOf(value: unknown, own: readonly string[]): string | null {
  return typeof value === "string" && isConnId(value) && own.includes(value) ? value : null;
}
