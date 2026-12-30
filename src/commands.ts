import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Repositories } from "./completion.ts";
import type { DevDebugger } from "./dev.ts";
import { isImportable, MANIFEST } from "./find.ts";
import type { Projects } from "./projects.ts";
import type { LanguageServers } from "./server.ts";
import { isDev, runTasks, type JpmTask } from "./tasklist.ts";
import type { Tasks } from "./tasks.ts";
import { manifestOf, type Node } from "./view.ts";

const RELEASES = "https://github.com/java-package-manager/jpm/releases/latest/download";

export function registerCommands(projects: Projects, tasks: Tasks, servers: LanguageServers, repositories: Repositories, dev: DevDebugger): vscode.Disposable[] {
  const { log } = projects;
  const command = (name: string, run: (node?: Node) => unknown) =>
    vscode.commands.registerCommand(name, async (node?: Node) => {
      try {
        return await run(node);
      } catch (e) {
        log.error(`${name}: ${e}`);
        void vscode.window.showErrorMessage(`jpm: ${e instanceof Error ? e.message : e}`, "Show Log").then((c) => c && log.show());
      }
    });

  const jpm = async (dir: string, title: string, ...args: string[]): Promise<string> => {
    const exe = projects.executable();
    if (!exe) throw new Error("jpm is not installed");
    log.info(`jpm ${args.join(" ")} (in ${dir})`);
    return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `jpm: ${title}`, cancellable: true }, (_, token) =>
      execute(exe, args, dir, token),
    );
  };

  const change = async (dir: string, title: string, ...args: string[]): Promise<void> => {
    await vscode.workspace.saveAll(false);
    const said = await jpm(dir, title, ...args);
    log.info(said);
    await projects.reload(true);
    vscode.window.setStatusBarMessage(`$(check) jpm: ${title} done`, 4000);
  };

  return [
    command("jpm.reload", () => projects.reload()),
    command("jpm.showLog", () => log.show()),
    command("jpm.restartLanguageServer", () => servers.sync(true)),
    command("jpm.runTask", async (node) => {
      if (node?.task) await vscode.tasks.executeTask(tasks.task(node.task));
    }),
    command("jpm.debugDev", async (node) => {
      const task = node?.task ?? (await pickDev(projects));
      if (task) await dev.start(task);
    }),
    command("jpm.openManifest", async (node) => {
      if (node?.dir) await vscode.window.showTextDocument(manifestOf(node.dir));
    }),
    command("jpm.install", async () => {
      const dir = await pickRoot(projects);
      if (dir) await change(dir, "installing dependencies", "install");
    }),
    command("jpm.update", async () => {
      const dir = await pickRoot(projects);
      if (dir) await change(dir, "updating dependencies", "update");
    }),
    command("jpm.addDependency", async (node) => {
      const dir = node?.dir ?? (await pickModule(projects));
      const key = dir && (await pickPackage(repositories));
      if (!key) return;
      const scope = await vscode.window.showQuickPick(
        [
          { label: "runtime", description: "compiled against and shipped", flag: [] },
          { label: "dev", description: "compiled against, not shipped", flag: ["--dev"] },
          { label: "test", description: "for the tests only", flag: ["--test"] },
        ],
        { title: `Add ${key}`, placeHolder: "What is it for?" },
      );
      if (scope) await change(dir, `adding ${key}`, "add", ...scope.flag, key);
    }),
    command("jpm.removeDependency", async (node) => {
      if (node?.dir && node.key) await change(node.dir, `removing ${node.key}`, "remove", node.key);
    }),
    command("jpm.why", async (node) => {
      if (node?.dir && node.key) await vscode.tasks.executeTask(tasks.task({ label: `why ${node.key}`, args: ["why", node.key], dir: node.dir }));
    }),
    command("jpm.newProject", async () => {
      const parent = (await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: "Folder for the new project", openLabel: "Create Here" }))?.[0];
      if (!parent) return;
      const name = await vscode.window.showInputBox({
        title: "New jpm project",
        prompt: "Name of the project and its folder",
        value: "my-app",
        validateInput: (v) => {
          if (!/^[A-Za-z0-9][\w.-]*$/.test(v)) return "Letters, digits, '-', '_' and '.'";
          return existsSync(join(parent.fsPath, v)) ? "This folder exists" : undefined;
        },
      });
      if (!name) return;
      mkdirSync(parent.fsPath, { recursive: true });
      await jpm(parent.fsPath, `creating ${name}`, "init", name);
      const folder = vscode.Uri.joinPath(parent, name);
      const choice = await vscode.window.showInformationMessage(`Created ${folder.fsPath}`, "Open", "Open in New Window");
      if (choice) await vscode.commands.executeCommand("vscode.openFolder", folder, { forceNewWindow: choice !== "Open" });
    }),
    command("jpm.import", async () => {
      const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath).filter(isImportable);
      const dir = folders.length > 1 ? await vscode.window.showQuickPick(folders, { title: "Import into jpm" }) : folders[0];
      if (!dir) throw new Error("no open folder has a Maven or Gradle build without a project.jsonc");
      const said = await jpm(dir, "importing the build", "import");
      log.info(said);
      await projects.reload();
      if (existsSync(join(dir, MANIFEST))) await vscode.window.showTextDocument(manifestOf(dir));
    }),
    command("jpm.installJpm", async () => {
      const windows = process.platform === "win32";
      const script = `${RELEASES}/${windows ? "install.ps1" : "install.sh"}`;
      const execution = windows
        ? new vscode.ProcessExecution("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `irm ${script} | iex`])
        : new vscode.ProcessExecution("sh", ["-c", `curl -fsSL ${script} | sh`]);
      const task = new vscode.Task({ type: "process" }, vscode.TaskScope.Workspace, "Install jpm", "jpm", execution);
      const running = await vscode.tasks.executeTask(task);
      const code = await new Promise<number | undefined>((resolve) => {
        const ended = vscode.tasks.onDidEndTaskProcess((e) => {
          if (e.execution !== running) return;
          ended.dispose();
          resolve(e.exitCode);
        });
      });
      if (code !== 0) throw new Error("the installation failed; its terminal says why");
      await projects.reload();
    }),
  ];
}

function execute(exe: string, args: string[], cwd: string, token: vscode.CancellationToken): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ["--color=never", ...args], { cwd, windowsHide: true, shell: /\.cmd$/i.test(exe), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const stop = token.onCancellationRequested(() => child.kill());
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      stop.dispose();
      if (code === 0) resolve(out.trim());
      else if (token.isCancellationRequested) reject(new Error("cancelled"));
      else reject(new Error((err || out).trim().replace(/^error: /, "")));
    });
  });
}

async function pickRoot(projects: Projects): Promise<string | undefined> {
  return await pick(projects.roots.map((r) => ({ label: projects.loaded.get(r)?.project.name ?? r, description: r, dir: r })));
}

async function pickModule(projects: Projects): Promise<string | undefined> {
  const modules = [...projects.loaded.values()].flatMap((l) => l.project.modules);
  return await pick(modules.map((m) => ({ label: m.name, description: vscode.workspace.asRelativePath(m.dir), dir: m.dir })));
}

async function pickDev(projects: Projects): Promise<JpmTask | undefined> {
  const modules = [...projects.loaded.values()].flatMap((l) => l.project.modules);
  const tasks = modules.flatMap((m) => runTasks(m).filter(isDev).map((task) => ({ label: `${m.name}: ${task.label}`, description: task.main, task })));
  if (tasks.length === 0) throw new Error('no module has a "main"');
  return tasks.length === 1 ? tasks[0]!.task : (await vscode.window.showQuickPick(tasks, { title: "Debug with jpm dev" }))?.task;
}

async function pick(items: { label: string; description: string; dir: string }[]): Promise<string | undefined> {
  if (items.length === 0) throw new Error("no jpm project is loaded");
  if (items.length === 1) return items[0]!.dir;
  const open = vscode.window.activeTextEditor?.document.uri.fsPath;
  const sorted = items.toSorted((a, b) => Number(open?.startsWith(b.dir) ?? false) - Number(open?.startsWith(a.dir) ?? false));
  return (await vscode.window.showQuickPick(sorted, { title: "jpm project" }))?.dir;
}

/** A search box over the repositories; what is typed can be taken as it is, for Git dependencies and versions. */
function pickPackage(repositories: Repositories): Promise<string | undefined> {
  const box = vscode.window.createQuickPick();
  box.title = "Add dependency";
  box.placeholder = "Search Maven Central, or type group:artifact@version or github:user/repo";
  box.matchOnDescription = true;
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    let abort = new AbortController();
    box.onDidChangeValue((value) => {
      clearTimeout(timer);
      abort.abort();
      abort = new AbortController();
      const { signal } = abort;
      const typed = value.includes(":") ? [{ label: value, description: "as typed", alwaysShow: true }] : [];
      box.items = typed;
      if (value.length < 3 || /^\w+:.*\/|@/.test(value)) return;
      timer = setTimeout(async () => {
        box.busy = true;
        const found = await repositories.search(value, signal).catch(() => []);
        if (signal.aborted) return;
        box.items = [...found.map((f) => ({ label: f.key, description: f.latest, alwaysShow: true })), ...typed.filter((t) => found.every((f) => f.key !== t.label))];
        box.busy = false;
      }, 300);
    });
    box.onDidAccept(() => {
      resolve(box.selectedItems[0]?.label);
      box.hide();
    });
    box.onDidHide(() => {
      clearTimeout(timer);
      abort.abort();
      resolve(undefined);
      box.dispose();
    });
    box.show();
  });
}
