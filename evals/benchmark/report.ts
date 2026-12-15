import type { Trial } from "./trial.ts";

export interface Pair {
  readonly model: string;
  readonly id: string;
  readonly sample: number;
  readonly stock: Trial;
  readonly app: Trial;
}

const sum = (values: ReadonlyArray<number | null>) =>
  values.every((n): n is number => n !== null) ? values.reduce((a, b) => a + b, 0) : null;

function metrics(trials: readonly Trial[]) {
  const calls = trials.flatMap((t) => t.calls);
  return {
    solved: trials.filter((t) => t.solved).length,
    regressions: trials.filter((t) => t.regression).length,
    retries: calls.length - trials.length,
    elapsedMs: sum(trials.map((t) => t.elapsedMs)),
    input: sum(calls.map((c) => c.usage.input)),
    output: sum(calls.map((c) => c.usage.output)),
    costUsd: sum(calls.map((c) => c.costUsd)),
  };
}

function issue(pair: Pair) {
  const trials = [pair.stock, pair.app];
  const error = trials.find((t) => t.error)?.error;
  if (error) return error;
  const models = new Set(trials.flatMap((t) => t.calls.map((c) => c.resolvedModel)));
  if (models.size !== 1 || !models.has(pair.model) || trials.some((t) => !t.calls.length))
    return "model mismatch";
  return undefined;
}

export function summarize(rows: readonly Pair[]) {
  return Array.from(new Set(rows.map((r) => r.model)), (model) => {
    const all = rows.filter((r) => r.model === model);
    const valid = all.filter((r) => !issue(r));
    const wins = valid.filter((r) => r.app.solved && !r.stock.solved).length;
    const losses = valid.filter((r) => !r.app.solved && r.stock.solved).length;
    const pairs = valid.length;
    const delta = pairs ? (100 * (wins - losses)) / pairs : null;
    const verdict = !pairs
      ? "No comparable pairs"
      : wins === losses
        ? "No net change"
        : wins > losses
          ? "More solved with Agent Space"
          : "More solved with stock";
    return {
      model,
      pairs,
      wins,
      losses,
      ties: pairs - wins - losses,
      delta,
      verdict,
      excluded: all.length - pairs,
      stock: pairs ? metrics(valid.map((r) => r.stock)) : null,
      app: pairs ? metrics(valid.map((r) => r.app)) : null,
    };
  });
}

function format(stats: ReturnType<typeof metrics> | null) {
  if (!stats) return "n/a";
  const tokens = sum([stats.input, stats.output]);
  return `${stats.solved} solved, ${stats.regressions} regressions, ${stats.retries} retries, ${((stats.elapsedMs ?? 0) / 1000).toFixed(1)}s, ${tokens ?? "n/a"} tokens, ${stats.costUsd === null ? "cost n/a" : "$" + stats.costUsd.toFixed(4)}`;
}

export function report(
  rows: readonly Pair[],
  revision: string,
  suite: string,
  prior?: {
    readonly sha: string;
    readonly stats: readonly { readonly model: string; readonly delta: number | null }[];
  },
) {
  const failures = rows.filter((p) => issue(p) || !p.app.solved || !p.stock.solved);
  const result = (t: Trial) => t.error ?? (t.solved ? "solved" : t.failures.join(", "));
  return [
    `# Agent Space benchmark · ${suite} · ${revision.slice(0, 10)}`,
    "",
    "Win and loss counts are from Agent Space’s perspective. Totals include retries for comparable pairs only. Costs are CLI estimates. Tokens include cache reads.",
    "",
    ...summarize(rows).flatMap((s) => [
      `## ${s.model}`,
      `${s.verdict} (${s.delta === null ? "n/a" : s.delta.toFixed(1) + " percentage points"}). ${s.wins} wins, ${s.ties} ties, ${s.losses} losses, ${s.excluded} excluded.`,
      ...(!prior || s.excluded || s.delta === null
        ? []
        : [
            `Change in solve advantage since ${prior.sha.slice(0, 10)} — ${(s.delta - prior.stats.find((t) => t.model === s.model)!.delta!).toFixed(1)} percentage points.`,
          ]),
      `- Stock — ${format(s.stock)}`,
      `- Agent Space — ${format(s.app)}`,
      "",
    ]),
    "## Cases to inspect",
    ...(failures.length
      ? failures.map(
          (p) =>
            `- ${p.model} / ${p.id} #${p.sample} — ${issue(p) ?? "stock " + result(p.stock) + " · Agent Space " + result(p.app)}`,
        )
      : ["Both sides passed every check. Add a harder development case before tuning."]),
    "",
    "These are observations on synthetic tasks. Repeating one task measures consistency, not generalization. Check losses and regressions first. Confirm a candidate on separate holdout tasks before adopting it.",
    "",
  ].join("\n");
}
