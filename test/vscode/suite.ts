import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Api } from "../../src/extension.ts";

const folder = () => vscode.workspace.workspaceFolders![0]!.uri.fsPath;
const file = (...path: string[]) => vscode.Uri.file(join(folder(), ...path));

async function until<T>(what: string, get: () => T | undefined | false | Promise<T | undefined | false>, seconds = 60): Promise<T> {
  const start = Date.now();
  const end = start + seconds * 1000;
  for (;;) {
    const value = await get();
    if (value) {
      if (Date.now() - start > 5000) console.log(`waited ${Date.now() - start} ms for ${what}`);
      return value;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const problems = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).map((d) => `${d.source}: ${d.message}`);
const errors = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter((d) => d.severity === vscode.DiagnosticSeverity.Error);

async function edit(uri: vscode.Uri, from: string, to: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const at = doc.getText().indexOf(from);
  assert.ok(at >= 0, `${from} is not in ${uri.fsPath}`);
  const change = new vscode.WorkspaceEdit();
  change.replace(uri, new vscode.Range(doc.positionAt(at), doc.positionAt(at + from.length)), to);
  await vscode.workspace.applyEdit(change);
}

async function save(uri: vscode.Uri): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  await until(`${uri.fsPath} to be saved`, async () => (await doc.save()) && !doc.isDirty && readFileSync(uri.fsPath, "utf8") === doc.getText(), 10);
}

const tests: [string, (api: Api) => Promise<void>][] = [
  [
    "loads the workspace",
    async (api) => {
      assert.deepEqual([...api.projects.errors], []);
      assert.deepEqual(api.projects.loaded.get(folder())?.project.modules.map((m) => m.name), ["core", "kotlin", "app"]);
    },
  ],
  [
    "Java resolves libraries, other modules and test libraries",
    async () => {
      for (const path of [["core", "src", "core", "Core.java"], ["app", "src", "app", "Main.java"], ["app", "test", "app", "MainTest.java"]]) {
        const doc = await vscode.workspace.openTextDocument(file(...path));
        await vscode.window.showTextDocument(doc);
        await until(`symbols of ${path.at(-1)}`, async () => {
          const found = await vscode.commands.executeCommand<unknown[]>("vscode.executeDocumentSymbolProvider", doc.uri);
          return found?.length > 0;
        });
        await until(`no errors in ${path.at(-1)}, not ${problems(doc.uri)}`, () => errors(doc.uri).length === 0);
      }
      const main = await vscode.workspace.openTextDocument(file("app", "src", "app", "Main.java"));
      const at = main.positionAt(main.getText().indexOf("json("));
      const definition = await until("the definition of Core.json", async () => {
        const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>("vscode.executeDefinitionProvider", main.uri, at);
        return found?.[0];
      });
      assert.equal(("uri" in definition ? definition.uri : definition.targetUri).fsPath, file("core", "src", "core", "Core.java").fsPath);
    },
  ],
  [
    "Java reports mistakes",
    async () => {
      const main = file("app", "src", "app", "Main.java");
      await edit(main, "Core.json(", "Core.yaml(");
      await until("an error for Core.yaml", () => errors(main).some((d) => d.message.includes("yaml")));
      await edit(main, "Core.yaml(", "Core.json(");
      await until("the error to go", () => errors(main).length === 0);
      await save(main);
    },
  ],
  [
    "Java sees the classes of Kotlin, and of Kotlin that was just saved",
    async () => {
      const [own, other] = [file("kotlin", "src", "words", "Shout.java"), file("app", "src", "app", "UsesKotlin.java")];
      for (const uri of [own, other]) {
        await vscode.window.showTextDocument(uri);
        await until(`symbols of ${uri.fsPath}`, async () => (await vscode.commands.executeCommand<unknown[]>("vscode.executeDocumentSymbolProvider", uri))?.length > 0);
        await until(`no errors in ${uri.fsPath}, not ${problems(uri)}`, () => errors(uri).length === 0);
      }
      await edit(other, "greet()", "farewell()");
      await until("an error for farewell", () => errors(other).some((d) => d.message.includes("farewell")));
      const kotlin = file("kotlin", "src", "words", "Greeting.kt");
      await edit(kotlin, "fun greet()", 'fun farewell(): String = "bye"\n    fun greet()');
      await save(kotlin);
      const saved = Date.now();
      const seen = async (what: string, seconds: number) => {
        const ok = await until(what, () => errors(other).length === 0, seconds).then(() => true, () => false);
        console.log(`PROBE ${what}: ${ok} after ${Date.now() - saved} ms; ${problems(other)}`);
        return ok;
      };
      const again = () => vscode.commands.executeCommand("java.execute.workspaceCommand", "java.project.refreshDiagnostics", other.toString(), "thisFile", false);
      if (!(await seen("as it is", 12))) {
        const tries: [string, () => Thenable<unknown> | Promise<unknown>][] = [
          ["only looking again", again],
          ["editing the file", async () => { await edit(other, "farewell()", "farewell( )"); }],
          ["updating kotlin", async () => { await vscode.commands.executeCommand("java.projectConfiguration.update", [file("kotlin")]); await new Promise((r) => setTimeout(r, 3000)); await again(); }],
          ["updating app", async () => { await vscode.commands.executeCommand("java.projectConfiguration.update", [file("app")]); await new Promise((r) => setTimeout(r, 3000)); await again(); }],
          ["building", async () => { console.log(`PROBE build ${await vscode.commands.executeCommand("java.workspace.compile", false)}`); await again(); }],
        ];
        for (const [what, run] of tries) {
          await run();
          if (await seen(what, 6)) break;
        }
      }
      await until("farewell to resolve", () => errors(other).length === 0, 1);
      await edit(other, "farewell()", "greet()");
      await save(other);
    },
  ],
  [
    "settings files of extensions have their schema",
    async (api) => {
      const schema = file("settings.schema.json");
      await vscode.workspace.fs.writeFile(
        schema,
        Buffer.from('{"type": "object", "additionalProperties": false, "properties": {"style": {"enum": ["palantir", "google"], "description": "The look of it"}}}'),
      );
      const loaded = api.projects.loaded.get(folder())!;
      loaded.extensions.push({ id: "me/tool", source: "project", commands: [], settings: { file: "tool settings.jsonc", schema: schema.fsPath } });
      const settings = file("app", "tool settings.jsonc");
      await vscode.workspace.fs.writeFile(settings, Buffer.from('{\n  "stile": "google", // wrong\n  "style": "none"\n}\n'));
      await vscode.window.showTextDocument(settings);
      await api.projects.reload(true);
      await until(`two problems, not ${problems(settings)}`, () => problems(settings).length === 2);
      assert.match(problems(settings).join(" "), /stile/);
      const doc = await vscode.workspace.openTextDocument(settings);
      const at = doc.positionAt(doc.getText().indexOf('"style"') + 3);
      const list = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", settings, doc.positionAt(doc.getText().indexOf('"none"') + 1));
      assert.ok(list.items.some((i) => i.label === '"palantir"'), JSON.stringify(list.items.map((i) => i.label)));
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", settings, at);
      assert.match(hovers.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n"), /The look of it/);
      await edit(settings, "{", `{\n  "$schema": "${schema}",`);
      await until("jpm to leave the file to VS Code", () => problems(settings).every((p) => !p.startsWith("jpm:")));
      await vscode.commands.executeCommand("workbench.action.files.revert");
    },
  ],
  [
    "a new dependency reaches Java when the manifest is saved",
    async (api) => {
      const manifest = file("app", "project.jsonc");
      await edit(manifest, '"workspace:core": "*",', '"workspace:core": "*",\n    "org.slf4j:slf4j-api": "2.0.17",');
      const loaded = new Promise<void>((done) => {
        const s = api.projects.onDidChange(() => {
          s.dispose();
          done();
        });
      });
      await save(manifest);
      await loaded;
      await api.ready();
      const main = file("app", "src", "app", "Main.java");
      await edit(main, "import core.Core;", "import core.Core;\nimport org.slf4j.Logger;");
      await edit(main, "public class Main {", "public class Main {\n    static Logger log;\n    static Loggr typo;");
      await until("the mistyped class", () => errors(main).some((d) => d.message.includes("Loggr")));
      await until(`slf4j to resolve, not ${problems(main)}`, () => !errors(main).some((d) => /slf4j|Logger cannot/.test(d.message)));
      await edit(main, "\n    static Loggr typo;", "");
      await save(main);
    },
  ],
  [
    "the debugger starts the main class with its resources",
    async () => {
      let output = "";
      const tracker = vscode.debug.registerDebugAdapterTrackerFactory("java", {
        createDebugAdapterTracker: () => ({
          onDidSendMessage: (m) => {
            if (m.event === "output") output += m.body.output;
          },
        }),
      });
      const ended = new Promise<void>((done) => vscode.debug.onDidTerminateDebugSession(() => done()));
      const config = { type: "java", name: "Main", request: "launch", mainClass: "app.Main", projectName: "app", console: "internalConsole" };
      assert.ok(await vscode.debug.startDebugging(vscode.workspace.workspaceFolders![0], config));
      await ended;
      tracker.dispose();
      assert.match(output, /\[1,2\]hi/);
    },
  ],
  [
    "jpm dev stops at a breakpoint, again after a change, and ends with the debugger",
    async (api) => {
      const main = file("app", "src", "app", "Main.java");
      const doc = await vscode.workspace.openTextDocument(main);
      const line = doc.positionAt(doc.getText().indexOf("System.out")).line;
      const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(main, new vscode.Position(line, 0)));
      vscode.debug.addBreakpoints([breakpoint]);
      let stops = 0;
      let task: vscode.TaskExecution | undefined;
      const subscriptions = [
        vscode.debug.registerDebugAdapterTrackerFactory("java", {
          createDebugAdapterTracker: () => ({ onDidSendMessage: (m) => void (m.event === "stopped" && m.body.reason === "breakpoint" && stops++) }),
        }),
        vscode.tasks.onDidStartTask((e) => void (e.execution.task.name === "debug dev" && (task = e.execution))),
        vscode.tasks.onDidEndTask((e) => void (e.execution === task && (task = undefined))),
      ];
      await vscode.commands.executeCommand("jpm.debugDev", { task: { label: "dev", args: ["dev"], dir: file("app").fsPath } });
      await until("the first stop", () => stops === 1);
      assert.ok(task);
      const run = vscode.debug.activeDebugSession!;
      const over = new Promise<void>((done) => subscriptions.push(vscode.debug.onDidTerminateDebugSession((s) => void (s.id === run.id && done()))));
      await vscode.commands.executeCommand("workbench.action.debug.continue");
      await over;
      assert.ok(task, "jpm dev waits for a change");
      await edit(main, "java.util.List.of(1, 2)", "java.util.List.of(1, 3)");
      await save(main);
      await until("a stop in the changed program", () => stops === 2);
      await vscode.debug.stopDebugging(vscode.debug.activeDebugSession);
      await until("jpm dev to end", () => !task);
      vscode.debug.removeBreakpoints([breakpoint]);
      for (const s of subscriptions) s.dispose();
      await edit(main, "java.util.List.of(1, 3)", "java.util.List.of(1, 2)");
      await save(main);
      assert.deepEqual([...api.projects.errors], []);
    },
  ],
  [
    "Java finds the tests",
    async () => {
      const kinds = await until("the tests", async () => {
        const found = await vscode.commands.executeCommand<{ fullName?: string; label?: string; children?: any[] }[]>(
          "java.execute.workspaceCommand",
          "vscode.java.test.findTestTypesAndMethods",
          file("app", "test", "app", "MainTest.java").toString(),
        );
        return found?.length > 0 && found;
      });
      assert.match(JSON.stringify(kinds), /works/);
    },
  ],
  [
    "the language server finds problems in project.jsonc",
    async (api) => {
      assert.deepEqual(api.servers.running, [folder()]);
      const manifest = file("app", "project.jsonc");
      await vscode.window.showTextDocument(manifest);
      await edit(manifest, '"main"', '"mian"');
      await until("a problem for mian", () => problems(manifest).some((p) => p.includes("mian")));
      await edit(manifest, '"mian"', '"main"');
      await until("the problem to go", () => problems(manifest).length === 0);
      await save(manifest);
    },
  ],
  [
    "versions complete once each",
    async () => {
      const manifest = await vscode.workspace.openTextDocument(file("app", "project.jsonc"));
      const at = manifest.positionAt(manifest.getText().indexOf("2.0.17") + 3);
      const list = await until("versions of slf4j", async () => {
        const found = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", manifest.uri, at);
        return found.items.some((i) => JSON.stringify(i.label).includes("2.0.17")) && found;
      });
      const labels = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
      assert.equal(labels.filter((l) => l.includes("2.0.17")).length, 1, labels.join(" "));
      assert.ok(labels.includes("^2.0.17"));
    },
  ],
  [
    "fields complete once each, with and without a schema line",
    async () => {
      const manifest = file("core", "project.jsonc");
      const labels = async () => {
        const doc = await vscode.workspace.openTextDocument(manifest);
        const at = doc.positionAt(doc.getText().indexOf('"name"') + 3);
        const list = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", manifest, at);
        return list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
      };
      const once = async () => (await labels()).filter((l) => l === "license").length === 1;
      await until("license from jpm", once);
      await edit(manifest, "{", `{\n  "$schema": "${file("schema.json")}",`);
      await vscode.workspace.fs.writeFile(file("schema.json"), Buffer.from('{"type": "object", "properties": {"name": {}, "license": {"type": "string"}}}'));
      await until("license from the schema", once);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    },
  ],
  [
    "tasks run jpm",
    async () => {
      const tasks = await vscode.tasks.fetchTasks({ type: "jpm" });
      const names = tasks.map((t) => t.name);
      for (const name of ["build", "test", "start", "check", "build --bundle", "hello", "app: test", "core: build"]) assert.ok(names.includes(name), `${name} in ${names}`);
      assert.ok(!names.includes("core: test"));
      const code = new Promise<number | undefined>((done) => {
        const s = vscode.tasks.onDidEndTaskProcess((e) => {
          s.dispose();
          done(e.exitCode);
        });
      });
      await vscode.tasks.executeTask(tasks.find((t) => t.name === "test")!);
      assert.equal(await code, 0);
    },
  ],
  [
    "javac's errors become problems",
    async () => {
      const core = file("core", "src", "core", "Core.java");
      const text = readFileSync(core.fsPath, "utf8");
      writeFileSync(core.fsPath, text.replace("return new", "return 1 + new Nothing() + new"));
      const tasks = await vscode.tasks.fetchTasks({ type: "jpm" });
      await vscode.tasks.executeTask(tasks.find((t) => t.name === "build")!);
      await until("jpm's problem", () => vscode.languages.getDiagnostics(core).some((d) => d.source === "jpm" && d.message.includes("cannot find symbol")));
      writeFileSync(core.fsPath, text);
    },
  ],
  [
    "git shows only the project's own files",
    async () => {
      const status = execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: folder(), encoding: "utf8" });
      assert.deepEqual(status.split("\n").filter((l) => /\.(project|classpath|factorypath|settings)/.test(l)), []);
    },
  ],
];

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<Api>("java-package-manager.jpm")!;
  const started = Date.now();
  const api = await extension.activate();
  await api.ready();
  console.log(`ready after ${Date.now() - started} ms`);
  await vscode.commands.executeCommand("jpm.projects.focus");
  const failed: string[] = [];
  const only = new RegExp(process.env.ONLY ?? "");
  for (const [name, test] of tests.filter(([name]) => only.test(name))) {
    const from = Date.now();
    try {
      await Promise.race([test(api), new Promise((_, stop) => setTimeout(() => stop(new Error("took longer than 90 s")), 90_000).unref())]);
      console.log(`ok   ${name} (${Date.now() - from} ms)`);
    } catch (e) {
      failed.push(name);
      console.log(`FAIL ${name}\n${e instanceof Error ? e.stack : e}`);
    }
  }
  if (failed.length > 0) throw new Error(`${failed.length} of ${tests.length} tests failed`);
}
