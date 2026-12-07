// Two small request checks shared by the routes that change something (moved out of lib/teams-api.ts in T-380 so that the Tasks portal route uses the SAME code, not a second variant).

/**
 * Same-site check. `Sec-Fetch-Site` must be absent or `same-origin`. For a POST the Messages composer also needs an `Origin` header equal to the request's own origin; `GET` does not look at `Origin`.
 */
export function sameSite(request: Request, method: "GET" | "POST"): boolean {
  const url = new URL(request.url);
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  return method === "GET" ? true : request.headers.get("origin") === url.origin;
}

/** The request's own origin, the way `sameSite` computes it. */
export const ownOrigin = (request: Request): string => new URL(request.url).origin;

/** The request body as text, read with a HARD cap (SL3): a declared length over the cap is refused at once, and the stream is cut as soon as it passes the cap, so a large body is never held in memory. `null` = too large or unreadable; "" = none. */
export async function bodyText(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) return null;
  let text = "";
  try {
    const reader = request.body?.getReader();
    if (!reader) return "";
    const dec = new TextDecoder();
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += dec.decode(value, { stream: true });
    }
    text += dec.decode();
  } catch {
    return null;
  }
  return text.length > max ? null : text;
}
