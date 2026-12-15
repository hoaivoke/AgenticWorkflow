/// <reference types="mdast-util-to-hast" />
import type { Root } from "mdast";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { unified } from "unified";

const mathParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: true })
  .freeze();

export function parseMarkdownWithMath(source: string) {
  return mathParser.parse(source);
}

/** Closed, parser-owned formulas with authored source for editors. */
export function markdownMathRanges(source: string, tree?: Root) {
  const ranges: Array<{
    start: number;
    end: number;
    source: string;
    tex: string;
    display: boolean;
    inTable: boolean;
  }> = [];
  if (!mayContainMath(source)) return ranges;
  const sourceOffset = source.startsWith("\uFEFF") ? 1 : 0;
  const visit = (node: Root | Root["children"][number], inTable = false) => {
    const table = inTable || node.type === "tableCell";
    if (
      node.type === "math" ||
      node.type === "inlineMath" ||
      (node.type === "code" && node.lang === "math")
    ) {
      const position = node.position;
      const parserStart = position?.start.offset;
      const parserEnd = position?.end.offset;
      if (!position || parserStart === undefined || parserEnd === undefined) return;
      const start = parserStart + sourceOffset;
      const end = parserEnd + sourceOffset;
      const authored = source.slice(start, end);
      if (node.type === "code") {
        const open = /^[ \t]*(`{3,}|~{3,})/.exec(authored)?.[1];
        const close = /[\r\n][ \t>]*(`{3,}|~{3,})[ \t\r]*$/.exec(authored)?.[1];
        if (!open || !close || open[0] !== close[0] || close.length < open.length) return;
        // An unclosed fence keeps a would-be closer (e.g. indented 4+ spaces) in its value.
        const valueLines = node.value ? node.value.split(/\r\n|\r|\n/).length : 0;
        const spanLines = position.end.line - position.start.line + 1;
        if (spanLines < valueLines + 2) return;
      }
      const display = node.type !== "inlineMath" || /^(?:\$\$|\\\[)/.test(authored);
      ranges.push({ start, end, source: authored, tex: node.value, display, inTable: table });
    } else if ("children" in node) node.children.forEach((child) => visit(child, table));
  };
  visit(tree ?? parseMarkdownWithMath(source));
  return ranges;
}

/** Messages without these characters skip math parsing entirely. */
export function mayContainMath(text: string): boolean {
  return mayContainInlineOrBlockMath(text) || /(?:`{3,}|~{3,})[ \t]*math\b/.test(text);
}

function mayContainInlineOrBlockMath(text: string): boolean {
  return mayContainDollarMath(text) || text.includes("\\(") || text.includes("\\[");
}

// Backslashes before `_`, `*`, or `~` are doubled too, or `\\_`/`\\*` would leave the marker unescaped.
const LITERAL_MATH_EMPHASIS = /(?<!\\)(\\*)([_*~])/g;
const MATH_CODE_FENCE = /^[ \t]*(?:`{3,}|~{3,})/;

/**
 * Escapes `_`, `*`, and `~` inside non-fenced TeX spans so Markdown renderers with math disabled
 * keep raw formulas literal instead of italicizing or striking through subscript/operator pairs.
 */
export function escapeLiteralMathEmphasis(source: string): string {
  if (!/[_*~]/.test(source) || !mayContainInlineOrBlockMath(source)) return source;
  const ranges = markdownMathRanges(source);
  if (ranges.length === 0) return source;
  let out = "";
  let from = 0;
  let changed = false;
  for (const { start, end } of ranges) {
    const raw = source.slice(start, end);
    if (MATH_CODE_FENCE.test(raw) || !/[_*~]/.test(raw)) continue;
    const escaped = raw.replace(LITERAL_MATH_EMPHASIS, "$1$1\\$2");
    if (escaped === raw) continue;
    out += source.slice(from, start) + escaped;
    from = end;
    changed = true;
  }
  return changed ? out + source.slice(from) : source;
}

/**
 * A `$` formula needs a closing `$` (or the second `$` of `$$`) after another `$` on its line and
 * not right after a space (micromark reads a tab as virtual spaces, which still close). So `$skill`
 * chips and prices skip the parser.
 */
function mayContainDollarMath(text: string): boolean {
  let opened = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\n" || char === "\r") {
      opened = false;
    } else if (char === "$") {
      if (opened && text[index - 1] !== " ") return true;
      opened = true;
    }
  }
  return false;
}

export function mathKind(className: string | undefined): "inline" | "display" | null {
  if (!className?.includes("language-math")) return null;
  if (className.includes("math-display")) return "display";
  return className.includes("math-inline") ? "inline" : null;
}
