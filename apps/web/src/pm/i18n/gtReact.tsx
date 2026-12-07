// t3code-pm: upstream files import gt-react through this module (vite.config.ts redirects them),
// so every string they show says PM3code where upstream's says T3 Code. PM files import the real one.
import { pmAppName } from "@t3tools/pm/identity";
import { PM_COPY_OVERRIDES } from "../phoneApp";
import {
  Currency,
  DateTime,
  GtInternalVar,
  mFallback as realMFallback,
  Num,
  RelativeTime,
  T as RealT,
  useGT as useUpstreamGT,
  useMessages as useUpstreamMessages,
  Var,
  type GT,
  type GTOptions,
} from "gt-react";
import { cloneElement, isValidElement, type ComponentProps, type ReactNode } from "react";

export * from "gt-react";

// T3 Connect's phone page means the official T3 Code app, so it keeps the name.
const OFFICIAL_T_HASHES: ReadonlySet<string> = new Set(["3260726e13a6882b"]);

const VARIABLES: ReadonlySet<unknown> = new Set([
  Var,
  GtInternalVar,
  Num,
  Currency,
  DateTime,
  RelativeTime,
]);

/** Rendered text with the name rewritten; variables hold the caller's values and stay. */
export function pmAppNameChildren(node: ReactNode): ReactNode {
  if (typeof node === "string") return pmAppName(node);
  if (Array.isArray(node)) {
    const mapped = node.map(pmAppNameChildren);
    return mapped.every((entry, index) => entry === node[index]) ? node : mapped;
  }
  if (!isValidElement<{ children?: ReactNode }>(node) || VARIABLES.has(node.type)) return node;
  const { children } = node.props;
  if (children === undefined || children === null) return node;
  const rewritten = pmAppNameChildren(children);
  if (rewritten === children) return node;
  return Array.isArray(rewritten)
    ? cloneElement(node, undefined, ...rewritten)
    : cloneElement(node, undefined, rewritten);
}

const sourceText = (node: ReactNode): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(sourceText).join("")
      : isValidElement<{ children?: ReactNode }>(node)
        ? sourceText(node.props.children)
        : "";
const OFFICIAL_T_SOURCES: ReadonlySet<string> = new Set([
  "Install T3 Code on your phone and sign in to T3 Connect to get push notifications and Live Activities.",
]);

// Rewrites what T renders, so the source keeps its translation key in every language.
export function T(props: ComponentProps<typeof RealT>) {
  const rendered = RealT(props);
  const hash = (props as { readonly _hash?: string })._hash;
  const official =
    (hash !== undefined && OFFICIAL_T_HASHES.has(hash)) ||
    OFFICIAL_T_SOURCES.has(sourceText(props.children).replace(/\s+/g, " ").trim());
  return official ? rendered : pmAppNameChildren(rendered);
}
T._gtt = RealT._gtt;

const isTemplate = (value: unknown): value is TemplateStringsArray =>
  Array.isArray(value) && "raw" in value;
const overrideFor = (strings: TemplateStringsArray, holes: readonly unknown[]) =>
  holes.length === 0 && strings.length === 1 ? PM_COPY_OVERRIDES.get(strings[0]!) : undefined;

// Hooks the React Compiler memoizes, so callers keep a stable function as upstream's do.
// Builds rewrite gt`...` to gt({ $_hash })`...` or gt({ $_hash, $_tree }, values), so every
// shape passes through and only the text it returns changes.
export function useGT(): GT {
  const gt = useUpstreamGT() as unknown as (...args: unknown[]) => unknown;
  const resolve = useUpstreamMessages();
  const finish = (strings: unknown, holes: readonly unknown[], text: unknown) => {
    const override = isTemplate(strings) ? overrideFor(strings, holes) : undefined;
    if (override !== undefined) return resolve(override);
    return typeof text === "string" ? pmAppName(text) : text;
  };
  return ((first: TemplateStringsArray | GTOptions, ...rest: unknown[]) => {
    if (isTemplate(first)) return finish(first, rest, gt(first, ...rest));
    const result = gt(first, ...rest);
    if (typeof result !== "function") return finish(undefined, rest, result);
    return (strings: TemplateStringsArray, ...holes: unknown[]) =>
      finish(strings, holes, (result as (...args: unknown[]) => unknown)(strings, ...holes));
  }) as GT;
}

export function useMessages(): ReturnType<typeof useUpstreamMessages> {
  const resolve = useUpstreamMessages();
  const pmResolve = (
    message: Parameters<typeof resolve>[0],
    values?: Parameters<typeof resolve>[1],
  ) => {
    const resolved = resolve(message, values);
    return typeof resolved === "string" ? pmAppName(resolved) : resolved;
  };
  return pmResolve as typeof resolve;
}

export const mFallback = ((message, values) => {
  const text = realMFallback(message, values);
  return typeof text === "string" ? pmAppName(text) : text;
}) as typeof realMFallback;
