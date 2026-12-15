import { markdownLinkDestinationScanner, visitMarkdownLines } from "./markdownLinks.ts";

export interface LiteralMathReplacement {
  readonly original: string;
  readonly escaped: string;
}

export interface LiteralMathRewrite {
  readonly source: string;
  readonly toOriginal: (offset: number) => number;
  readonly replacements: ReadonlyArray<LiteralMathReplacement>;
}

export interface LiteralMathOptions {
  /**
   * When true (default), escapes `\(…\)` and `\[…\]` delimiters so CommonMark renders the
   * authored `\(` / `\)` / `\[` / `\]` characters literally instead of unescaping them.
   */
  readonly preserveDelimiters?: boolean;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

interface LiteralMathSpan {
  readonly kind: "dollar" | "double-dollar" | "paren" | "bracket";
  readonly start: number;
  readonly end: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  readonly excluded: ReadonlyArray<Range>;
}

// Backslashes before `_`, `*`, or `~` are doubled too, or `\\_`/`\\*` would leave the marker unescaped.
const LITERAL_MATH_EMPHASIS = /(?<!\\)(\\*)([_*~])/g;
const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]/;
const PLAIN_NUMERIC_CITATION = /^\s*\d+(?:\s*,\s*\d+)*\s*$/;
const RAW_HTML_CONTAINER_OPEN = /<(pre|script|style|textarea)(?=[\s/>])[^>]*>/iy;
const AUTOLINK_OR_HTML_TAG =
  /<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*|\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?\/?)>/y;

function countRun(text: string, start: number, end: number, char: string): number {
  let pos = start;
  while (pos < end && text[pos] === char) pos += 1;
  return pos - start;
}

/** Matches a CommonMark inline code span starting at `start` within `[start, limit)`. */
function matchInlineCodeSpan(text: string, start: number, limit: number): number {
  const ticks = countRun(text, start, limit, "`");
  let pos = start + ticks;
  while (pos < limit) {
    const next = text.indexOf("`", pos);
    if (next < 0 || next >= limit) return -1;
    const closeTicks = countRun(text, next, limit, "`");
    if (closeTicks === ticks) return next + closeTicks;
    pos = next + closeTicks;
  }
  return -1;
}

/** Skips an HTML comment, raw HTML container (`<pre>`), HTML tag, or `<scheme:...>` autolink. */
function matchHtmlOrAutolink(text: string, start: number, limit: number): number {
  if (text.startsWith("<!--", start)) {
    const close = text.indexOf("-->", start + 4);
    return close >= 0 && close + 3 <= limit ? close + 3 : limit;
  }
  RAW_HTML_CONTAINER_OPEN.lastIndex = start;
  const container = RAW_HTML_CONTAINER_OPEN.exec(text);
  if (container && container.index + container[0].length <= limit) {
    const closeRe = new RegExp(`</${container[1]}\\s*>`, "gi");
    closeRe.lastIndex = container.index + container[0].length;
    const close = closeRe.exec(text);
    return close && close.index + close[0].length <= limit ? close.index + close[0].length : limit;
  }
  AUTOLINK_OR_HTML_TAG.lastIndex = start;
  const tag = AUTOLINK_OR_HTML_TAG.exec(text);
  if (tag && tag.index + tag[0].length <= limit) return tag.index + tag[0].length;
  return -1;
}

function isDisallowedSingleDollarClose(text: string, close: number): boolean {
  const before = text[close - 1] ?? "";
  const after = text[close + 1] ?? "";
  if (before === " " || before === "\t") return true;
  if (after >= "0" && after <= "9") return true;
  // Shell variable lists like `$HOME,$PATH`, `$HOME,$_PATH`, `$HOME,${PATH}`, `$HOME,$(pwd)`.
  if ((before === "," || before === ";" || before === "/") && /[A-Za-z0-9_{?@(]/.test(after)) {
    return true;
  }
  return false;
}

function matchSingleDollar(
  text: string,
  start: number,
  limit: number,
  scanDestination: (offset: number) => { readonly end: number } | null,
): LiteralMathSpan | null {
  const first = text[start + 1];
  if (
    start + 1 >= limit ||
    first === undefined ||
    first === "$" ||
    first === " " ||
    first === "\t" ||
    first === "\n" ||
    first === "\r"
  ) {
    return null;
  }
  let lineEnd = limit;
  for (let i = start + 1; i < limit; i += 1) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") {
      lineEnd = i;
      break;
    }
  }
  const excluded: Range[] = [];
  let pos = start + 1;
  while (pos < lineEnd) {
    const ch = text[pos]!;
    if (ch === "\\") {
      pos += pos + 1 < lineEnd ? 2 : 1;
      continue;
    }
    if (ch === "`") {
      const codeEnd = matchInlineCodeSpan(text, pos, lineEnd);
      if (codeEnd > pos) {
        excluded.push({ start: pos, end: codeEnd });
        pos = codeEnd;
        continue;
      }
      pos += countRun(text, pos, lineEnd, "`");
      continue;
    }
    if (ch === "<") {
      const htmlEnd = matchHtmlOrAutolink(text, pos, lineEnd);
      if (htmlEnd > pos) {
        excluded.push({ start: pos, end: htmlEnd });
        pos = htmlEnd;
        continue;
      }
    }
    if (ch === "]" && text[pos + 1] === "(") {
      const dest = scanDestination(pos + 1);
      if (dest && dest.end <= lineEnd) {
        excluded.push({ start: pos + 1, end: dest.end });
        pos = dest.end;
        continue;
      }
    }
    if (ch === "$") {
      if (text[pos + 1] === "$") {
        pos += countRun(text, pos, lineEnd, "$");
        continue;
      }
      if (!isDisallowedSingleDollarClose(text, pos)) {
        return {
          kind: "dollar",
          start,
          end: pos + 1,
          bodyStart: start + 1,
          bodyEnd: pos,
          excluded,
        };
      }
    }
    pos += 1;
  }
  return null;
}

function matchDelimitedBlock(
  text: string,
  start: number,
  limit: number,
  kind: "double-dollar" | "paren" | "bracket",
  scanDestination: (offset: number) => { readonly end: number } | null,
): LiteralMathSpan | null {
  const openLen = 2;
  const closeChar = kind === "double-dollar" ? "$" : kind === "paren" ? ")" : "]";
  const excluded: Range[] = [];
  let pos = start + openLen;
  while (pos < limit) {
    const ch = text[pos]!;
    if (kind === "double-dollar") {
      if (ch === "\\") {
        pos += pos + 1 < limit ? 2 : 1;
        continue;
      }
      if (ch === "`") {
        const codeEnd = matchInlineCodeSpan(text, pos, limit);
        if (codeEnd > pos) {
          excluded.push({ start: pos, end: codeEnd });
          pos = codeEnd;
          continue;
        }
        pos += countRun(text, pos, limit, "`");
        continue;
      }
      if (ch === "$" && text[pos + 1] === "$") {
        if (text[pos + 2] === "$") {
          pos += countRun(text, pos, limit, "$");
          continue;
        }
        if (text.slice(start + openLen, pos).trim().length === 0) return null;
        return {
          kind,
          start,
          end: pos + 2,
          bodyStart: start + openLen,
          bodyEnd: pos,
          excluded,
        };
      }
      pos += 1;
      continue;
    }

    // `\(…\)` and `\[…\]`
    if (ch === "\\") {
      const next = text[pos + 1];
      if (next === closeChar) {
        const body = text.slice(start + openLen, pos);
        if (body.length === 0) return null;
        if (kind === "bracket" && PLAIN_NUMERIC_CITATION.test(body)) return null;
        return {
          kind,
          start,
          end: pos + 2,
          bodyStart: start + openLen,
          bodyEnd: pos,
          excluded,
        };
      }
      pos += next !== undefined ? 2 : 1;
      continue;
    }
    if (ch === "`") {
      const codeEnd = matchInlineCodeSpan(text, pos, limit);
      if (codeEnd > pos) {
        excluded.push({ start: pos, end: codeEnd });
        pos = codeEnd;
        continue;
      }
      pos += countRun(text, pos, limit, "`");
      continue;
    }
    if (ch === "<") {
      const htmlEnd = matchHtmlOrAutolink(text, pos, limit);
      if (htmlEnd > pos) {
        excluded.push({ start: pos, end: htmlEnd });
        pos = htmlEnd;
        continue;
      }
    }
    if (ch === "]" && text[pos + 1] === "(") {
      const dest = scanDestination(pos + 1);
      if (dest && dest.end <= limit) {
        excluded.push({ start: pos + 1, end: dest.end });
        pos = dest.end;
        continue;
      }
    }
    pos += 1;
  }
  return null;
}

/** Finds non-code, single-block inline segments via CommonMark line/block structure. */
function inlineSegments(text: string): Array<{ start: number; end: number }> {
  const segments: Array<{ start: number; end: number }> = [];
  let current: { start: number; end: number } | null = null;
  visitMarkdownLines(text, (line, start, code, boundary) => {
    const end = start + line.length;
    if (code) {
      current = null;
      return;
    }
    if (boundary === "around") {
      current = null;
      segments.push({ start, end });
      return;
    }
    if (boundary === "start" || current === null || start > current.end + 1) {
      current = { start, end };
      segments.push(current);
      return;
    }
    current.end = end;
  });
  return segments;
}

function scanSegmentLiteralMath(
  text: string,
  segStart: number,
  segEnd: number,
  scanDestination: (offset: number) => { readonly end: number } | null,
): LiteralMathSpan[] {
  const slice = text.slice(segStart, segEnd);
  if (!slice.includes("$") && !slice.includes("\\(") && !slice.includes("\\[")) return [];
  const spans: LiteralMathSpan[] = [];
  let pos = segStart;
  while (pos < segEnd) {
    const ch = text[pos]!;
    if (ch === "\\") {
      const next = text[pos + 1];
      if (next === "(" || next === "[") {
        const span = matchDelimitedBlock(
          text,
          pos,
          segEnd,
          next === "(" ? "paren" : "bracket",
          scanDestination,
        );
        if (span) {
          spans.push(span);
          pos = span.end;
          continue;
        }
      }
      if (next !== undefined && ASCII_PUNCTUATION.test(next)) {
        pos += 2;
        continue;
      }
      pos += 1;
      continue;
    }
    if (ch === "`") {
      const codeEnd = matchInlineCodeSpan(text, pos, segEnd);
      pos = codeEnd > pos ? codeEnd : pos + countRun(text, pos, segEnd, "`");
      continue;
    }
    if (ch === "<") {
      const htmlEnd = matchHtmlOrAutolink(text, pos, segEnd);
      if (htmlEnd > pos) {
        pos = htmlEnd;
        continue;
      }
    }
    if (ch === "]" && text[pos + 1] === "(") {
      const dest = scanDestination(pos + 1);
      if (dest && dest.end <= segEnd) {
        pos = dest.end;
        continue;
      }
    }
    if (ch === "$") {
      if (text[pos + 1] === "$") {
        if (text[pos + 2] === "$") {
          pos += countRun(text, pos, segEnd, "$");
          continue;
        }
        const span = matchDelimitedBlock(text, pos, segEnd, "double-dollar", scanDestination);
        if (span) {
          spans.push(span);
          pos = span.end;
          continue;
        }
        pos += 2;
        continue;
      }
      const span = matchSingleDollar(text, pos, segEnd, scanDestination);
      if (span) {
        spans.push(span);
        pos = span.end;
        continue;
      }
    }
    pos += 1;
  }
  return spans;
}

/**
 * Rewrites literal TeX spans (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`) outside Markdown code blocks,
 * inline code spans, link destinations, and block boundaries so a non-math Markdown parser
 * preserves raw formulas without italicizing `_`/`*`, striking through `~`, or stripping `\(`/`\[`.
 *
 * Returns `null` when nothing changes, with zero extra Markdown/WASM parses.
 */
export function rewriteLiteralMath(
  text: string,
  options: LiteralMathOptions = {},
): LiteralMathRewrite | null {
  const preserveDelimiters = options.preserveDelimiters !== false;
  const hasDollar = text.includes("$");
  const hasTexDelim = text.includes("\\(") || text.includes("\\[");
  if (!hasDollar && !hasTexDelim) return null;
  if ((!preserveDelimiters || !hasTexDelim) && !/[_*~]/.test(text)) return null;

  const scanDestination = text.includes("](") ? markdownLinkDestinationScanner(text) : () => null;
  const spans: LiteralMathSpan[] = [];
  for (const { start, end } of inlineSegments(text)) {
    const found = scanSegmentLiteralMath(text, start, end, scanDestination);
    for (const span of found) spans.push(span);
  }
  if (spans.length === 0) return null;

  const segments: Array<{
    readonly rewritten: number;
    readonly original: number;
    readonly added: number;
  }> = [{ rewritten: 0, original: 0, added: 0 }];
  const replacements: LiteralMathReplacement[] = [];
  let out = "";
  let from = 0;
  let totalAdded = 0;

  const replaceRange = (origStart: number, origEnd: number, replacement: string) => {
    out += text.slice(from, origStart) + replacement;
    const delta = replacement.length - (origEnd - origStart);
    if (delta !== 0) {
      totalAdded += delta;
      segments.push({ rewritten: out.length, original: origEnd, added: totalAdded });
    }
    from = origEnd;
  };

  for (const span of spans) {
    const escapeDelim = preserveDelimiters && (span.kind === "paren" || span.kind === "bracket");
    const body = text.slice(span.bodyStart, span.bodyEnd);
    const hasEmphasis = /[_*~]/.test(body);
    if (!escapeDelim && !hasEmphasis) continue;

    const spanOutStart = out.length + (span.start - from);
    const openChar = span.kind === "paren" ? "(" : "[";
    const closeChar = span.kind === "paren" ? ")" : "]";

    if (escapeDelim) {
      // `\\` renders a literal `\`, and `\(`/`\[` keeps the bracket literal so `\[a\](b)` cannot link.
      replaceRange(span.start, span.bodyStart, `\\\\\\${openChar}`);
    }

    if (hasEmphasis) {
      const subRanges: Range[] = [];
      let cursor = span.bodyStart;
      for (const skip of span.excluded) {
        if (skip.start > cursor) subRanges.push({ start: cursor, end: skip.start });
        cursor = Math.max(cursor, skip.end);
      }
      if (cursor < span.bodyEnd) subRanges.push({ start: cursor, end: span.bodyEnd });

      for (const sub of subRanges) {
        const piece = text.slice(sub.start, sub.end);
        if (!/[_*~]/.test(piece)) continue;
        for (const match of piece.matchAll(LITERAL_MATH_EMPHASIS)) {
          const origStart = sub.start + match.index;
          const origEnd = origStart + match[0].length;
          const slashes = match[1]!;
          const marker = match[2]!;
          replaceRange(origStart, origEnd, `${slashes}${slashes}\\${marker}`);
        }
      }
    }

    if (escapeDelim) {
      replaceRange(span.bodyEnd, span.end, `\\\\\\${closeChar}`);
    }

    const original = text.slice(span.start, span.end);
    const spanOutEnd = out.length + (span.end - from);
    const escaped = out.slice(spanOutStart) + (span.end > from ? text.slice(from, span.end) : "");
    if (escaped !== original && spanOutEnd >= spanOutStart) {
      replacements.push({ original, escaped });
    }
  }

  if (totalAdded === 0) return null;
  out += text.slice(from);
  return {
    source: out,
    replacements,
    toOriginal: (offset) => {
      let low = 0;
      let high = segments.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >>> 1;
        if (segments[mid]!.rewritten <= offset) low = mid;
        else high = mid - 1;
      }
      const segment = segments[low]!;
      const next = segments[low + 1];
      const mapped = offset - segment.added;
      return next ? Math.min(mapped, next.original) : mapped;
    },
  };
}

export function escapeLiteralMathEmphasis(source: string, options?: LiteralMathOptions): string {
  return rewriteLiteralMath(source, options)?.source ?? source;
}
