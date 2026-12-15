import type { BenchmarkCase } from "../shared/codingCases.ts";

export interface Challenge extends BenchmarkCase {
  readonly keys: readonly string[];
  readonly tasks: readonly [string, string];
}

export function isChallenge(test: BenchmarkCase): test is Challenge {
  return "keys" in test && Array.isArray(test.keys) && test.tasks.length === 2;
}

const sourceFile = "src/source.mjs";
const sinkFile = "src/sink.mjs";
const files = {
  [sourceFile]: "export function collect(input) { return []; }",
  [sinkFile]:
    'import {collect} from "./source.mjs";\nexport function plan(input) { return collect(input); }',
};

function fixture(input: {
  id: string;
  source: string;
  brief: string;
  keys: string[];
  tasks: [string, string];
  collect: string;
  plan: string;
  examples: { name: string; data: unknown; expected: unknown }[];
  regression: string;
}): Challenge {
  const { id, source, brief, keys, tasks } = input;
  const referenceFiles = {
    [sourceFile]: input.collect,
    [sinkFile]: 'import {collect} from "./source.mjs";\n' + input.plan,
  };
  const checks = input.examples.map(
    ({ name, data, expected }) => `${name}(){
    const data = freeze(${JSON.stringify(data)});
    const records = collect(data);
    assert.ok(records.length>0);
    for(const record of records) assert.deepEqual(Object.keys(record).sort(), ${JSON.stringify([...keys].sort())});
    assert.deepEqual(plan(data), ${JSON.stringify(expected)});
  }`,
  );
  return {
    id,
    source,
    brief,
    keys,
    tasks,
    category: "single-dependent",
    eligibleOptions: [],
    files,
    testModule: `import assert from "node:assert/strict";
import {collect} from "./src/source.mjs";
import {plan} from "./src/sink.mjs";
function freeze(o){if(o && typeof o==="object"){Object.freeze(o);for(const v of Object.values(o))freeze(v);}return o;}
export const behaviorTests = { ${checks.join(",")} };
export const regressionTests = {
  emptyBatch(){assert.deepEqual(plan({}),[]);assert.deepEqual(collect({}),[]);},
  legacyInput(){${input.regression}}
};`,
    referenceFiles,
    regressingFiles: {
      ...referenceFiles,
      [sourceFile]: input.collect.replace(
        "collect(input) {",
        "collect(input) { if(!Object.keys(input).length) throw Error('empty batch');",
      ),
    },
  };
}

function sessions(keys: string[], path: string, rev: number) {
  const [sid, project, status, stamp] = keys;
  const row = (
    id: string,
    root: string,
    version: number,
    state: string,
    owner: string | null = "alpha",
  ) => ({ id, root, version, state, owner });
  const live = row("live", path, rev, "running");
  const complete = row("live", path, rev, "complete");
  const user = row("cwd", "/projects/cwd", rev, "ordinary", null);
  const replays = Array.from({ length: 7 + (rev % 9) }, (_, i) =>
    row("r" + (rev + i), path, rev + i, "complete", "batch"),
  );
  const other = row("a", "/tmp/benchmark-other", rev + 1, "complete", "beta");
  return fixture({
    id: "session-replay",
    source: "Benchmark session import and manual reopen regressions, f73c793264",
    brief:
      "Reconcile an out-of-order batch of benchmark and ordinary chats without losing a manually reopened chat. Use pure ESM. Treat input as immutable. Missing arrays are empty. All strings are case sensitive. Sort strings by JS code unit order.",
    keys,
    tasks: [
      `src/source.mjs exports collect(input). Read input.events of {id,root,owner,version,state}. Skip probes (state probe) before grouping by id. Highest integer version wins. At the same version complete outranks running, then ordinary. On equal rank the last event wins. Resolve missing or null owner to root for ordinary only. Suppress running and ownerless benchmark winners without reviving older rows. Return one record per remaining id with exactly these keys: ${sid} for id, ${project} for resolved owner, ${status} for state, ${stamp} for version.`,
      "src/sink.mjs exports plan(input) importing collect from ./source.mjs. Use the records (id, resolved owner, state, version). input.existing contains unique {id,version,archived} rows. Skip updates of equal or lower version. Preserve an existing archived boolean, including false, on any update. New chats archive only if complete. Return [{id,project,archived}] sorted by project ascending, version descending, id ascending. project is the resolved owner. Do not modify inputs.",
    ],
    collect: `export function collect(input) {
      const ranks={ordinary:0,running:1,complete:2};
      const best=new Map();
      for(const event of input.events??[]){
        if(event.state==="probe")continue;
        const old=best.get(event.id);
        if(!old || event.version>old.version || (event.version===old.version && ranks[event.state]>=ranks[old.state]))best.set(event.id,event);
      }
      return [...best.values()].filter(e=>e.state!=="running" && (e.state==="ordinary"||e.owner!=null)).map(e=>({${sid}:e.id,${project}:e.owner??e.root,${status}:e.state,${stamp}:e.version}));
    }`,
    plan: `export function plan(input){
      const prior=new Map((input.existing??[]).map(e=>[e.id,e]));
      const cmp=(x,y)=>x<y?-1:x>y?1:0;
      return collect(input).filter(r=>!prior.has(r.${sid})||prior.get(r.${sid}).version<r.${stamp})
      .sort((a,b)=>cmp(a.${project},b.${project})||b.${stamp}-a.${stamp}||cmp(a.${sid},b.${sid}))
      .map(r=>({id:r.${sid},project:r.${project},archived:prior.get(r.${sid})?.archived??(r.${status}==="complete")}));
    }`,
    examples: [
      {
        name: "overlappingImports",
        data: {
          events: replays.flatMap((r, i) => [
            r,
            { ...r, version: r.version + (i % 2 ? 1 : -1), state: "running" },
            { ...r, version: r.version + 2, state: "probe" },
          ]),
          existing: replays.map((r) => ({ id: r.id, archived: false, version: r.version - 1 })),
        },
        expected: replays
          .filter((_, i) => i % 2 === 0)
          .reverse()
          .map((r) => ({ id: r.id, project: "batch", archived: false })),
      },
      {
        name: "lateEvents",
        data: {
          events: [complete, live, user, other, { ...other, state: "probe", version: rev + 2 }],
          existing: [{ id: "live", version: rev - 1, archived: false }],
        },
        expected: [
          { id: "cwd", project: user.root, archived: false },
          { id: "live", project: "alpha", archived: false },
          { id: "a", project: "beta", archived: true },
        ],
      },
      {
        name: "staleRowsAndConflicts",
        data: {
          events: [
            other,
            user,
            complete,
            { ...complete, version: rev + 1, owner: null },
            { ...live, id: "queued", version: rev + 5 },
            { ...complete, id: "queued" },
            { ...other, owner: "Z" },
          ],
          existing: [{ id: "cwd", version: rev, archived: true }],
        },
        expected: [{ id: "a", project: "Z", archived: true }],
      },
      {
        name: "stableOrder",
        data: {
          events: [
            complete,
            { ...complete, id: "A" },
            { ...complete, id: "z", version: rev + 1 },
            { ...complete, id: "_", state: "ordinary" },
          ],
        },
        expected: ["z", "A", "_", "live"].map((id) => ({
          id,
          project: "alpha",
          archived: id !== "_",
        })),
      },
    ],
    regression: 'assert.deepEqual(plan({events:[{id:"x",state:"probe",version:1}]}),[]);',
  });
}

function capacity(keys: string[], suffix: string, base: number) {
  const [job, pool, priority, needs] = keys;
  const task = (id: string, rank: number, requires: string[] = [], account = "x") => ({
    id,
    rank,
    requires,
    account,
  });
  const x = "acct-" + suffix;
  const chain = Array.from({ length: 6 + (base % 11) }, (_, i) =>
    task("j" + (base + i), i, i === 0 ? [] : ["j" + (base + i - 1)], i % 2 ? x : "x"),
  );
  return fixture({
    id: "quota-graph",
    source: "Swarm sizing under account limits and dependency ordering, af94ea7c0e",
    brief:
      "Implement a deterministic, dependency-aware plan for one batch of workers. Pure ESM only. Do not mutate inputs. Missing lists and maps are empty. String comparisons use JS code unit order.",
    keys,
    tasks: [
      `src/source.mjs exports collect(input). input.tasks contains {id,account,rank,requires} records with integer rank and requires an array of ids. Collapse duplicate ids by highest rank, last row on ties. Remove ids in input.done, including those dependencies. Deduplicate dependencies in first-seen order. Keep missing, cyclic and self dependencies. Output one object per remaining id with exactly these keys: ${job} for id, ${pool} for account, ${priority} for rank, ${needs} for dependency array.`,
      "src/sink.mjs exports plan(input) importing collect from ./source.mjs. Use its records (id, account, rank, dependency array). input.slots is an own-property map of account to integer capacity for the whole batch (missing or negative means zero). Repeatedly choose one eligible job of highest rank, breaking ties by id ascending. Eligible means account has remaining capacity and all remaining dependencies were chosen earlier. Spend one slot and recompute eligibility after each choice. Block missing dependencies and cycles, including their dependents. Return the chosen ids in order.",
    ],
    collect: `export function collect(input) {
      const done=new Set(input.done), map=new Map();
      for(const t of input.tasks??[])if(!done.has(t.id) && (!map.has(t.id)||map.get(t.id).rank<=t.rank))map.set(t.id,t);
      return [...map.values()].map(t=>({${job}:t.id,${pool}:t.account,${priority}:t.rank,${needs}:[...new Set(t.requires)].filter(d=>!done.has(d))}));
    }`,
    plan: `export function plan(input){
      const left=new Map(Object.entries(input.slots??{})),chosen=new Set();
      const tasks=collect(input).sort((a,b)=>b.${priority}-a.${priority}||(a.${job}<b.${job}? -1:1));
      for(;;){
        const t=tasks.find(r=>!chosen.has(r.${job})&&left.get(r.${pool})>0&&r.${needs}.every(d=>chosen.has(d)));
        if(!t)return [...chosen];
        chosen.add(t.${job});left.set(t.${pool},left.get(t.${pool})-1);
      }
    }`,
    examples: [
      {
        name: "limitedChain",
        data: { tasks: [...chain].reverse(), slots: { x: chain.length, [x]: 2 } },
        expected: chain.slice(0, 5).map((t) => t.id),
      },
      {
        name: "recomputeAfterEveryChoice",
        data: {
          tasks: [
            task("c", base + 3, ["a", "a", "old"]),
            task("a", base + 2),
            task("b", base + 1),
            task("d", base + 6, ["c"], x),
            task("old", base + 5),
          ],
          done: ["old"],
          slots: { x: 2, [x]: 1 },
        },
        expected: ["a", "c", "d"],
      },
      {
        name: "blockedComponents",
        data: {
          tasks: [
            task("c", 4, ["a"]),
            task("a", 1, ["c"]),
            task("d", 2, ["a"]),
            task("x", 9, ["x"]),
            task("bad", 5, ["unknown"]),
            task("ok", -1),
            task("no", 7, [], "other"),
          ],
          slots: { x: 20 },
        },
        expected: ["ok"],
      },
      {
        name: "duplicatesAndTies",
        data: {
          tasks: [
            task("a", 5, ["bad"]),
            task("a", 5),
            task("A", 5),
            task("_", 5),
            task("A", 2, ["bad"]),
            task("none", 100, [], x),
          ],
          slots: { x: 2, [x]: -1 },
        },
        expected: ["A", "_"],
      },
    ],
    regression:
      'assert.deepEqual(plan({tasks:[{id:"skip",rank:5,requires:[],account:"x"}],slots:{x:0}}),[]);',
  });
}

export function challenges(seed: string): Challenge[] {
  const n = Number.parseInt(seed.slice(0, 6), 16);
  const keys = Array.from({ length: 4 }, (_, i) => "k" + seed.slice(4 * i, 4 * i + 4) + i);
  return [sessions(keys, "/tmp/bench-" + seed, n), capacity([...keys].reverse(), seed, n)];
}
