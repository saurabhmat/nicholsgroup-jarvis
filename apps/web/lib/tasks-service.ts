// The one Tasks snapshot service of this server process (T-378): the Monday reads, the company's settings and connection, and the daily call counter, wired to the cache in ./tasks-snapshot.ts.
// Server only. The cache lives in this module's memory and nowhere else (rule 6).
import "server-only";
import { findMondayConnection, mondayCallStore, mondayReads, mondaySettings } from "@nichols/connectors/monday-reader";
import { createTasksSnapshot } from "./tasks-snapshot";

export const tasksService = createTasksSnapshot({ reads: mondayReads, settings: mondaySettings, connection: findMondayConnection, calls: mondayCallStore });
