// Constants of the portal writes that the browser and the route both need (T-380). No imports at all (not even zod), so a client component may import values from here.
/** At most this many ranked projects (the database refuses more as well). */
export const MAX_RANKED = 50;
export const TASK_PRIORITY_WORDS = ["Critical", "High", "Medium", "Low"] as const;
export type TaskPriorityWord = (typeof TASK_PRIORITY_WORDS)[number];
