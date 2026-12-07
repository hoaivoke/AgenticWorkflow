// t3code-pm: upstream files import gt-react-native through this module (metro.config.js redirects
// them), so every string they show says PM3code where upstream's says T3 Code. PM files import the real one.
import { pmAppName } from "@t3tools/pm/identity";
import {
  Currency,
  DateTime,
  mFallback as realMFallback,
  Num,
  RelativeTime,
  T as RealT,
  useGT as useUpstreamGT,
  useMessages as useUpstreamMessages,
  Var,
  type GT,
  type GTOptions,
} from "gt-react-native";
import { cloneElement, isValidElement, type ComponentProps, type ReactNode } from "react";

export * from "gt-react-native";

const VARIABLES: ReadonlySet<unknown> = new Set([Var, Num, Currency, DateTime, RelativeTime]);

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

// Rewrites what T renders, so the source keeps its translation key in every language.
export function T(props: ComponentProps<typeof RealT>) {
  return pmAppNameChildren(RealT(props));
}
T._gtt = RealT._gtt;

const isTemplate = (value: unknown): value is TemplateStringsArray =>
  Array.isArray(value) && "raw" in value;

// Hooks the React Compiler memoizes, so callers keep a stable function as upstream's do.
// Builds can rewrite gt`...` to gt({ $_hash })`...` or gt({ $_hash, $_tree }, values), so every
// shape passes through and only the text it returns changes.
export function useGT(): GT {
  const gt = useUpstreamGT() as unknown as (...args: unknown[]) => unknown;
  const finish = (text: unknown) => (typeof text === "string" ? pmAppName(text) : text);
  return ((first: TemplateStringsArray | GTOptions, ...rest: unknown[]) => {
    const result = gt(first, ...rest);
    if (isTemplate(first) || typeof result !== "function") return finish(result);
    return (strings: TemplateStringsArray, ...holes: unknown[]) =>
      finish((result as (...args: unknown[]) => unknown)(strings, ...holes));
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
