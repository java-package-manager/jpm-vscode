import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { findJpm, findRoots, isImportable } from "../../src/find.ts";
import { wantedAt } from "../../src/manifest.ts";
import type { Loaded, Module } from "../../src/model.ts";
import { Relay } from "../../src/relay.ts";
import { Frames, JpmApi, JpmError } from "../../src/rpc.ts";
import { moduleTasks, projectTasks } from "../../src/tasklist.ts";

const temp = mkdtempSync(join(tmpdir(), "jpm-vscode-unit-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function put(path: string, text = "{}"): string {
  const file = join(temp, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

test("only the outermost projects are roots, and build output is skipped", () => {
  for (const f of ["repo/a/project.jsonc", "repo/a/fixture/project.jsonc", "repo/x/b/project.jsonc", "repo/dist/project.jsonc", "repo/.cache/project.jsonc"]) put(f);
  assert.deepEqual(findRoots(join(temp, "repo")), [join(temp, "repo/a"), join(temp, "repo/x/b")]);
  assert.deepEqual(findRoots(join(temp, "missing")), []);
});

test("a Maven or Gradle folder can be imported until it has a manifest", () => {
  const dir = dirname(put("maven/pom.xml"));
  assert.equal(isImportable(dir), true);
  put("maven/project.jsonc");
  assert.equal(isImportable(dir), false);
});

test("jpm comes from the setting, then JPM_HOME, the home folder and PATH", { skip: process.platform === "win32" }, () => {
  const home = join(temp, "home");
  const [own, ofHome, onPath] = ["own/jpm", "home/.jpm/bin/jpm", "path/jpm"].map((p) => put(p)) as [string, string, string];
  for (const f of [own, ofHome, onPath]) chmodSync(f, 0o755);
  const env = { PATH: dirname(onPath) };
  assert.equal(findJpm(own, env, home), own);
  assert.equal(findJpm("/nowhere/jpm", env, home), undefined);
  assert.equal(findJpm("", env, home), ofHome);
  assert.equal(findJpm("", env, join(temp, "nobody")), onPath);
  assert.equal(findJpm("", { JPM_HOME: join(temp, "none"), PATH: "" }, home), undefined);
});

test("messages are read however they are cut", () => {
  const bytes = Buffer.from(Frames.encode({ a: "ü" }) + Frames.encode({ b: 2 }));
  for (let cut = 0; cut <= bytes.length; cut++) {
    const frames = new Frames();
    assert.deepEqual([...frames.push(bytes.subarray(0, cut)), ...frames.push(bytes.subarray(cut))], [{ a: "ü" }, { b: 2 }]);
  }
});

test("a jpm that ends at once is an error with what it said", { skip: process.platform === "win32" }, async () => {
  const exe = put("bad/jpm", "#!/bin/sh\necho 'no such command' >&2\nexit 2\n");
  chmodSync(exe, 0o755);
  await assert.rejects(JpmApi.start(exe, temp, "0", () => {}), (e) => e instanceof JpmError && e.text === "no such command");
  await assert.rejects(JpmApi.start(join(temp, "none"), temp, "0", () => {}), /could not be started/);
});

test("completion knows package names from versions", () => {
  const at = (text: string) => {
    const offset = text.indexOf("|");
    return wantedAt(text.replace("|", ""), offset);
  };
  assert.deepEqual(at('{"runtime": {"com.goo|"}}'), { what: "key", typed: "com.goo", from: 13, to: 22 });
  assert.equal(at('{"test": {"a:b": "1|"}}')?.what, "version");
  assert.equal(at('{"dev": {"a:b": {"version": "|"}}}')?.what, "version");
  for (const no of ['{"dev": {"a:b": {"exclude": ["|"]}}}', '{"name": "a|"}', '{"runtime": {"workspace:a": "|"}}', '{"runtime": |{}}', '{"runt|ime": {}}'])
    assert.equal(at(no), undefined, no);
});

const module = (name: string, main: Record<string, string> = {}): Module => ({
  name, version: "1", dir: `/w/${name}`, relativeDir: name, main, dependencies: [], packages: [], jdk: { release: 21 },
  scripts: [{ name: "gen", run: "echo", kind: "command" }],
  folders: { sources: [], resources: [], tests: [], testResources: [], generatedSources: [], exclude: [] },
});

function loaded(modules: Module[]): Loaded {
  const commands = [{ name: "format", aliases: [], options: [{ name: "--all", description: "every file" }] }];
  return {
    root: "/w", jpmVersion: "0.37.1", classpaths: {}, extensions: [{ id: "org/jpm-format", source: "project", commands }],
    project: { dir: "/w", name: "w", workspace: modules.length > 1, scripts: [{ name: "hello", run: "", kind: "command" }], modules },
  };
}

test("tasks are those that can run", () => {
  const labels = (l: Loaded, tests: boolean) => projectTasks(l, () => tests).flatMap((g) => g.tasks.map((t) => t.label));
  const plain = labels(loaded([module("a"), module("b")]), false);
  for (const no of ["test", "start", "build --native"]) assert.ok(!plain.includes(no), no);
  for (const yes of ["build", "format", "format --all", "hello"]) assert.ok(plain.includes(yes), yes);
  assert.ok(!plain.includes("gen"));
  assert.ok(labels(loaded([module("a", { main: "A", server: "B" })]), true).includes("start server"));
  assert.deepEqual(moduleTasks(module("a", { main: "A" }), true).map((t) => t.args.join(" ")), ["build", "test", "start", "dev", "run gen"]);
});

test("each JVM is joined with the debugger that attaches to it", async () => {
  let waiting = 0;
  const relay = await Relay.open(() => waiting++);
  const join = async (port: number): Promise<Socket> => {
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    return socket;
  };
  const soon = () => new Promise((r) => setTimeout(r, 50));
  try {
    const first = await join(relay.jvmPort);
    first.write("JDWP-Handshake");
    await soon();
    assert.equal(waiting, 1);
    const attached = await join(relay.debuggerPort);
    assert.equal(String((await once(attached, "data"))[0]), "JDWP-Handshake", "what came before the debugger is not lost");
    attached.write("hello");
    assert.equal(String((await once(first, "data"))[0]), "hello");
    first.end();
    await once(attached, "close");

    const early = await join(relay.debuggerPort);
    const second = await join(relay.jvmPort);
    second.write("x");
    assert.equal(String((await once(early, "data"))[0]), "x");
    assert.equal(waiting, 1, "a debugger was there already");
    early.destroy();
    await once(second, "close");
  } finally {
    relay.close();
  }
});
