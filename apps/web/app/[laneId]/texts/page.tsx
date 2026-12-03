import { ShellModulePage } from "@/components/module-page";

// T-346 (D-103 (b)): "Messages" under the menu group "Messages": a placeholder for messages from a phone number (WhatsApp later, T-348). It belongs to no module, so every company shows it (D-109 (a));
// T-348 adds its own gate to NAV_OF. The page reads nothing beyond the lane check.
export default function Page(props: PageProps<"/[laneId]/texts">) {
  return <ShellModulePage module="texts" params={props.params} />;
}
