/** Byte-bounded views of board posts, shared by `read_board` and automatic wakeups. */

/** One `read_board` response: bytes of post text and rows. */
export const READ_BOARD_MAX_BYTES = 16_000;
export const READ_BOARD_MAX_POSTS = 50;
/** One post inside a wakeup: the start and the end are kept, the middle is read on demand. */
const WAKE_POST_HEAD_BYTES = 2_800;
const WAKE_POST_TAIL_BYTES = 1_000;
/** All posts of one wakeup. The newest post is always included. */
export const WAKE_TOTAL_BYTES = 12_000;

const isContinuation = (byte: number | undefined) => byte !== undefined && (byte & 0xc0) === 0x80;

export const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

/** UTF-8 bytes `[start, end)` of `text`, moved inward to whole characters. */
export function sliceBytes(text: string, start: number, end: number) {
  const bytes = Buffer.from(text, "utf8");
  let from = Math.min(Math.max(start, 0), bytes.length);
  let to = Math.min(Math.max(end, from), bytes.length);
  while (from < bytes.length && isContinuation(bytes[from])) from += 1;
  while (to > from && isContinuation(bytes[to])) to -= 1;
  return {
    text: bytes.subarray(from, to).toString("utf8"),
    start: from,
    end: to,
    total: bytes.length,
  };
}

export const readBoardCall = (args: Readonly<Record<string, string | number>>) =>
  `read_board ${JSON.stringify(args)}`;

/** `text`, or its start and end around a marker that names the exact call for the middle. */
export function excerptPost(
  text: string,
  seq: number,
  extraArgs: Readonly<Record<string, string>> = {},
): string {
  if (byteLength(text) <= WAKE_POST_HEAD_BYTES + WAKE_POST_TAIL_BYTES) return text;
  const head = sliceBytes(text, 0, WAKE_POST_HEAD_BYTES);
  const tail = sliceBytes(text, head.total - WAKE_POST_TAIL_BYTES, head.total);
  const call = readBoardCall({ seq, offset: head.end, ...extraArgs });
  return `${head.text}\n[… #${seq} bytes ${head.end}–${tail.start} of ${head.total} omitted; to read them: ${call} …]\n${tail.text}`;
}
