import { cases, type BenchmarkCase } from "../shared/codingCases.ts";

const reference = `export function page(posts, { channel = "main", cursor, bytes = 16000, count = 50 } = {}) {
  const rows = [];
  const head = posts.at(-1)?.seq ?? 0;
  for (const {seq, body, room} of posts) {
    if (cursor && seq < cursor.seq) continue;
    if (channel !== "*" && room !== "main" && room !== channel) continue;
    const data = Buffer.from(body);
    let start = seq === cursor?.seq ? cursor.offset : 0;
    while ((data[start] & 192) === 128) start++;
    if (start >= data.length) continue;
    let end = Math.min(start + bytes, data.length);
    while ((data[end] & 192) === 128) end--;
    if (end === start || rows.length === count) return {head, rows, next:{seq, offset:start}};
    rows.push({seq, body:data.toString("utf8", start, end)});
    bytes -= end - start;
    if (end < data.length) return {head, rows, next:{seq, offset:end}};
  }
  return {head, rows, next:null};
}`;

const board: BenchmarkCase = {
  id: "board-resume",
  category: "single-dependent",
  source: "Swarm board paging and cross-channel wakeup regressions, f33b9ea9c9",
  brief:
    "Workers following a busy board lose text when a long post crosses pages. Fix page() in src/board.mjs. Inputs are sorted by unique increasing positive seq with nonempty well-formed Unicode bodies.",
  tasks: [
    "Keep the current visibility rules and return {head,rows,next}. head is the highest seq on the entire board, or 0 if empty. Keep rows as {seq,body}. Do not mutate inputs.",
    "Pack visible rows in order up to count (positive) and bytes (default 16000, at least 4, UTF-8 body bytes across all rows, excluding metadata). Include the maximal prefix of a partially fitting post, even after earlier rows. Never split a code point or output an empty row.",
    "next is null when exhausted, otherwise {seq,offset} of the first unread visible code point (offset in UTF-8 bytes within that post). Accept that cursor to resume inclusively. If inside a code point, advance to the following boundary. Skip exhausted posts. A missing or hidden seq resumes at the next visible post from byte 0.",
  ],
  eligibleOptions: [],
  files: {
    "src/board.mjs": `export function page(posts, { channel = "main", count = 50 } = {}) {
  const rows = posts.filter(p => channel === "*" || p.room === "main" || p.room === channel)
    .slice(0, count).map(({seq,body}) => ({seq,body}));
  return {head:posts.at(-1)?.seq ?? 0, rows, next:null};
}`,
  },
  referenceFiles: { "src/board.mjs": reference },
  regressingFiles: { "src/board.mjs": reference.replace('channel = "main"', 'channel = "*"') },
  testModule: `import assert from "node:assert/strict";
import { page } from "./src/board.mjs";
const posts = Object.freeze([
  {seq:2,room:"main",body:"hi"},
  {seq:4,room:"private",body:"hidden"},
  {seq:7,room:"dev",body:"é🌱日a"},
  {seq:8,room:"main",body:"ok"},
  {seq:12,room:"private",body:"last"},
].map(Object.freeze));
const read = opts => page(posts,{channel:"dev", ...opts});
export const behaviorTests = {
  partialAfterEarlierRow() {
    assert.deepEqual(read({bytes:7}), {head:12,rows:[{seq:2,body:"hi"},{seq:7,body:"é"}],next:{seq:7,offset:2}});
    assert.deepEqual(read({bytes:5}), {head:12,rows:[{seq:2,body:"hi"},{seq:7,body:"é"}],next:{seq:7,offset:2}});
  },
  cursorGranularity() {
    assert.deepEqual(read({cursor:{seq:7,offset:3},bytes:4}), {head:12,rows:[{seq:7,body:"日a"}],next:{seq:8,offset:0}});
    for (const seq of [4,5]) assert.deepEqual(read({cursor:{seq,offset:2},count:1}).rows,[{seq:7,body:"é🌱日a"}]);
    assert.deepEqual(read({cursor:{seq:7,offset:99}}).rows,[{seq:8,body:"ok"}]);
  },
  exactEndHasNoPhantomCursor() {
    assert.deepEqual(read({count:1}).next,{seq:7,offset:0});
    assert.equal(read({count:3,bytes:14}).next,null);
    assert.equal(read({cursor:{seq:8,offset:2}}).next,null);
  },
  losslessReplay() {
    for(let bytes=4; bytes<=16; bytes++) for(const count of [1,2,4]) {
      let cursor;
      const parts = [];
      for(let i=0; i<12; i++) {
        const result = read({cursor,bytes,count});
        assert.equal(result.head,12);
        assert.ok(result.rows.length<=count && result.rows.every(r=>r.body.length>0));
        const text = result.rows.map(r=>r.body).join("");
        assert.ok(Buffer.byteLength(text)<=bytes);
        parts.push(text);
        cursor = result.next;
        if(cursor===null) break;
      }
      assert.equal(cursor,null);
      assert.equal(parts.join(""),"hié🌱日aok");
    }
  }
};
export const regressionTests = {
  defaultScopeAndRealHead() {
    assert.deepEqual(page(posts),{head:12,rows:[{seq:2,body:"hi"},{seq:8,body:"ok"}],next:null});
  },
  allRoomsAndEmptyBoard() {
    assert.deepEqual(page(posts,{channel:"*"}).rows, posts.map(({seq,body})=>({seq,body})));
    assert.deepEqual(page([]), {head:0,rows:[],next:null});
  }
};`,
};

export const suites = {
  development: [
    ...cases.filter((c) => c.category === "single-dependent" || c.category === "independent-multi"),
    board,
  ],
  holdout: cases.filter(
    (c) => c.category === "mixed-collision" || c.category === "capacity-bounded",
  ),
};
