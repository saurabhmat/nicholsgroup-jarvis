import { SignalTextsPage } from "@/components/signal/signal-messages-page";

// T-346 (D-103 (b)): "Messages" under the menu group "Messages". T-396: Signal's company page (docs/specs/signal.md 9.1): today's "not set up yet" card while the company has no Signal, otherwise the person's own
// conversations. It belongs to no module, so every company shows it (D-109 (a)); the heading is fixed text and the lane check and the page's own reads stream inside Suspense (the page stays synchronous).
// The address (`?conv=`, `?pages=`) is read inside that Suspense, never here.
export default function Page(props: PageProps<"/[laneId]/texts">) {
  return <SignalTextsPage params={props.params} searchParams={props.searchParams} />;
}
