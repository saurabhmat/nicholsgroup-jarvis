// Time helpers of the Home cards that hold no component code, so the group Home can use them without pulling in the news card (and its refresh action).
export const BUSINESS_TZ = "America/New_York";

export const safeZone = (tz: string): string => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return BUSINESS_TZ;
  }
};

/** "7:00 AM" today, otherwise "Nov 11, 7:00 AM", in the viewer's zone. */
export function newsTime(iso: string, tz: string, now: Date): string {
  const zone = safeZone(tz);
  const d = new Date(iso);
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(x);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(d);
  return day(d) === day(now) ? clock : `${new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric" }).format(d)}, ${clock}`;
}
