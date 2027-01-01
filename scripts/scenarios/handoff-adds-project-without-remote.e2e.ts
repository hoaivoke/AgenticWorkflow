import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { T3_HOME } from "../e2e.config.ts";
import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { run } from "./shell.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const decodePairing = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  runPromise(run("git", args, { cwd })).then(({ stdout }) => stdout);
const write = (file: string, text: string) =>
  runPromise(Effect.flatMap(FileSystem.FileSystem, (fs) => fs.writeFileString(file, text)));
const read = (file: string) =>
  runPromise(Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file)));
const refs = (cwd: string) => git(cwd, "for-each-ref", "--format=%(refname) %(objectname)");

test("A move brings along a project without a remote", WEB, async ({ t3, app, screen }) => {
  const source = await t3.project("Field Notes", { "notes.md": "first\n", "plan.md": "first\n" });
  const origin = app.baseUrl ?? "";
  const server = startSecondServer(origin);
  try {
    const { host } = await server.ready;
    const remote = makeState(SECOND_HOME);
    const unrelated = await remote.state.project("WeatherApp", { "forecast.md": "unrelated\n" });
    const unrelatedRefs = await refs(unrelated);
    await runPromise(
      Effect.gen(function* () {
        const primary = yield* rpcClient(T3_HOME, origin);
        const pairing = yield* remote.cli(["auth", "pairing", "create", "--json"]);
        const { credential } = yield* decodePairing(pairing.stdout);
        yield* primary["peerLinks.link"]({
          url: host,
          pairingCode: credential,
          access: "full-access",
        });
      }).pipe(Effect.scoped),
    );

    const thread = await t3.thread({
      project: source,
      title: "Ready to move",
      messages: ["Start"],
    });
    await write(`${source}/notes.md`, "staged\n");
    await git(source, "add", "notes.md");
    await write(`${source}/plan.md`, "unstaged\n");
    await write(`${source}/new.md`, "untracked\n");

    await t3.open(thread);
    await screen.getByRole("button", "Thread actions for Ready to move").tap();
    await screen.getByRole("menuitem", "Continue on another machine…").tap();
    await screen.getByRole("button", /^Move to /).waitFor();
    await app.screenshot("move-destination");
    await expect(
      screen.getByText(/^Field Notes is not on .+ yet\. It will be added with its files\.$/),
    ).toBeVisible();
    await screen.getByRole("button", /^Move to /).tap();
    await screen.getByText("Thread moved", { exact: true }).waitFor();
    await app.screenshot("moved");

    const landed = await runPromise(
      Effect.gen(function* () {
        const destination = yield* rpcClient(SECOND_HOME, host);
        const item = yield* destination["orchestration.subscribeShell"]({}).pipe(Stream.runHead);
        if (item._tag !== "Some" || item.value.kind !== "snapshot") throw Error("No snapshot");
        const { projects, threads } = item.value.snapshot;
        const moved = threads.find(({ title }) => title === "Ready to move");
        return projects.find(({ id }) => id === moved?.projectId);
      }).pipe(Effect.scoped),
    );
    expect(landed?.title).toBe("Field Notes");
    const added = landed?.workspaceRoot ?? "";
    expect(await git(added, "rev-parse", "main")).toBe(await git(source, "rev-parse", "main"));
    expect(await git(added, "status", "--porcelain")).toBe(
      await git(source, "status", "--porcelain"),
    );
    expect(await read(`${added}/new.md`)).toBe("untracked\n");
    expect(await refs(unrelated)).toBe(unrelatedRefs);
    expect((await git(unrelated, "worktree", "list")).trim().split("\n").length).toBe(1);
  } finally {
    await server.stop();
  }
});
