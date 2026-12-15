import type { ComposerContextClipboardFragment } from "@t3tools/contracts";
import {
  formatComposerContextReference,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import type { LiteralMathReplacement } from "@t3tools/shared/markdownLiteralMath";
import type { SelectionCopyEvent } from "react-native-enriched-markdown";

/**
 * Restores authored TeX when native Copy as Markdown exports our temporary literal-math escapes
 * (e.g. iOS `PasteboardUtils` returning the cached mutated Markdown on a full selection).
 */
export function restoreCopiedLiteralMathMarkdown(
  copied: string,
  renderedMarkdown: string,
  originalMarkdown: string,
  replacements: ReadonlyArray<LiteralMathReplacement>,
): string {
  if (replacements.length === 0) return copied;
  if (copied === renderedMarkdown) return originalMarkdown;
  let restored = copied;
  for (const { original, escaped } of replacements) {
    if (restored.includes(escaped)) restored = restored.replaceAll(escaped, original);
  }
  return restored;
}

/**
 * Attaches T3 context metadata when a copied selection includes a context reference backed by
 * `fragment`, canonicalizing matched link labels to their record labels. Selections without
 * matching records leave the native clipboard untouched.
 */
export function writeCopiedSelectionComposerContext(
  event: Pick<SelectionCopyEvent, "format" | "text">,
  fragment: ComposerContextClipboardFragment,
  attach: (
    text: string,
    fragment: ComposerContextClipboardFragment,
    expectedText: string,
  ) => Promise<void>,
  expectedText: string = event.text,
): boolean {
  if (event.format === "imageUrls") return false;
  const recordById = new Map(fragment.records.map((record) => [record.contextId, record]));
  let matched = false;
  const canonical = replaceComposerContextReferences(event.text, (reference) => {
    const record = recordById.get(reference.contextId);
    if (!record) return reference.source;
    matched = true;
    return formatComposerContextReference({ ...reference, label: record.label });
  });
  if (!matched) return false;
  void attach(canonical, fragment, expectedText).catch(() => {});
  return true;
}
