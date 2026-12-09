// The fake Signal bridge relay (MSW) for tests: the implementation lives with the other provider fakes in ../testing/msw/signal/handlers.ts (the one place `msw` may be imported); this is its address in the
// Signal folder (T-394, spec 16). Nothing in the production code imports it.
export * from "../testing/msw/signal/handlers";
