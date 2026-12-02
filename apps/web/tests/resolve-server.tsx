// Test helper (T-349): resolves a server-component tree far enough for jsdom: async components are awaited, Suspense is replaced by its children; client components and DOM elements are left for React to render.
import { cloneElement, isValidElement, Suspense, type ReactNode } from "react";

type El = { type: unknown; props: { children?: ReactNode } };

export async function resolveServer(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => resolveServer(n)));
  if (!isValidElement(node)) return node;
  const el = node as unknown as El;
  if (el.type === Suspense) return resolveServer(el.props.children);
  if (typeof el.type === "function" && (el.type as { constructor: { name: string } }).constructor.name === "AsyncFunction") {
    return resolveServer(await (el.type as (p: unknown) => Promise<ReactNode>)(el.props));
  }
  if (el.props.children === undefined) return node;
  const kids = await resolveServer(el.props.children);
  return cloneElement(node, undefined, ...(Array.isArray(kids) ? kids : [kids]));
}
