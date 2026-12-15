import { describe, expect, it, vi } from "vite-plus/test";
import {
  type ComposerContextClipboardFragment,
  type ComposerContextId,
  EnvironmentId,
} from "@t3tools/contracts";
import { rewriteLiteralMath } from "@t3tools/shared/markdownLiteralMath";
import {
  restoreCopiedLiteralMathMarkdown,
  writeCopiedSelectionComposerContext,
} from "./selectionCopyComposerContext";

const fragment: ComposerContextClipboardFragment = {
  version: 1,
  source: { environmentId: EnvironmentId.make("env-1") },
  records: [
    {
      version: 1,
      kind: "file",
      contextId: "file_1" as ComposerContextId,
      label: "index.ts",
      name: "index.ts",
      mimeType: "text/typescript",
      sizeBytes: 120,
      attachmentId: "att-1",
    },
  ],
};

describe("writeCopiedSelectionComposerContext", () => {
  it("attaches context metadata and canonicalizes matched record labels for plain and markdown copies", () => {
    const attach = vi.fn().mockResolvedValue(undefined);
    const copied =
      "Check [short](t3-context://v1/file/file_1) and [other](t3-context://v1/file/unknown_id)";
    const canonical =
      "Check [index.ts](t3-context://v1/file/file_1) and [other](t3-context://v1/file/unknown_id)";

    expect(
      writeCopiedSelectionComposerContext({ format: "plain", text: copied }, fragment, attach),
    ).toBe(true);
    expect(
      writeCopiedSelectionComposerContext({ format: "markdown", text: copied }, fragment, attach),
    ).toBe(true);
    expect(attach).toHaveBeenCalledTimes(2);
    expect(attach).toHaveBeenNthCalledWith(1, canonical, fragment, copied);
    expect(attach).toHaveBeenNthCalledWith(2, canonical, fragment, copied);
  });
});

describe("restoreCopiedLiteralMathMarkdown", () => {
  it("restores authored TeX when Copy as Markdown exports temporary literal-math escapes", () => {
    const original = "Formula $a*b*c$ and \\(s_x = E_\\theta(x)\\).";
    const rewritten = rewriteLiteralMath(original)!;
    expect(rewritten.source).not.toBe(original);

    expect(
      restoreCopiedLiteralMathMarkdown(
        rewritten.source,
        rewritten.source,
        original,
        rewritten.replacements,
      ),
    ).toBe(original);
    expect(
      restoreCopiedLiteralMathMarkdown(
        rewritten.replacements[0]!.escaped,
        rewritten.source,
        original,
        rewritten.replacements,
      ),
    ).toBe("$a*b*c$");
  });
});
