import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { describe, environment, MARKER, OUTPUT, uniqueNames } from "./eclipse.ts";
import { isBelow, listing } from "./folders.ts";
import { isSince, type Loaded } from "./model.ts";
import type { Projects } from "./projects.ts";

const JAVA = "redhat.java";
const RECORD = `${OUTPUT}/written.json`;
/** The first jpm that compiles only the first of two files at the same path. */
const SHARING_SINCE = [0, 48] as const;
const OPTIONAL = [".factorypath", ".settings/org.eclipse.jdt.apt.core.prefs"];
const IGNORED = ["/.project", "/.classpath", "/.factorypath", "/.settings/"];
/** Java reads the folders in the background and does not say when it has; the later times are for slow machines. */
const REREAD_MILLIS = [500, 4000, 10_000];
/** One change of files, such as a renamed folder or a checkout, comes as many events. */
const SETTLE_MILLIS = 400;
const run = promisify(execFile);

interface JavaApi {
  serverMode?: string;
  serverReady?(): Promise<boolean>;
  getProjectSettings?(uri: string, keys: string[]): Promise<Record<string, unknown>>;
}

/** Keeps the Java extension's view of the modules the same as jpm's. */
export class JavaSupport implements vscode.Disposable {
  private readonly projects: Projects;
  private readonly state: vscode.Memento;
  private queue: Promise<void> = Promise.resolve();
  private asking = false;
  private names = new Map<string, Map<string, string>>();
  private readonly subscriptions: vscode.Disposable[] = [];
  /** The folders where a file can replace another or be replaced, with the folders of the modules that list them. */
  private replacing = new Map<string, Set<string>>();
  private touchedModules = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(projects: Projects, state: vscode.Memento) {
    this.projects = projects;
    this.state = state;
    const watcher = vscode.workspace.createFileSystemWatcher("**/*", false, true, false);
    const touched = (uri: vscode.Uri) => this.touched(uri.fsPath);
    this.subscriptions.push(watcher, watcher.onDidCreate(touched), watcher.onDidDelete(touched));
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const s of this.subscriptions) s.dispose();
  }

  sync(): Promise<void> {
    this.queue = this.queue.then(() => this.update()).catch((e) => this.projects.log.error(`Java support: ${e}`));
    return this.queue;
  }

  /** Lets the Java extension read the folders of classes that jpm compiled again, which it does not watch. */
  refresh(folders: string[]): Promise<void> {
    this.queue = this.queue.then(() => this.reread(folders)).catch((e) => this.projects.log.error(`Java support: ${e}`));
    return this.queue;
  }

  /** Describes the modules again that list a folder in which a file, or a folder of files, came or went. */
  private touched(path: string): void {
    if (/[\\/]\.(cache|git)([\\/]|$)/.test(path)) return;
    const at = normal(path);
    const modules = [...this.replacing].filter(([folder]) => folder === at || isBelow(folder, at) || isBelow(at, folder)).flatMap(([, dirs]) => [...dirs]);
    if (modules.length === 0) return;
    for (const dir of modules) this.touchedModules.add(dir);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const only = this.touchedModules;
      this.touchedModules = new Set();
      this.queue = this.queue.then(() => this.update(only)).catch((e) => this.projects.log.error(`Java support: ${e}`));
    }, SETTLE_MILLIS);
  }

  /** What the Java extension calls the module in `dir`. */
  projectName(dir: string): string | undefined {
    for (const l of this.projects.loaded.values())
      for (const m of l.project.modules) if (m.dir === dir) return this.names.get(l.root)?.get(m.name) ?? m.name;
    return undefined;
  }

  private async reread(folders: string[]): Promise<void> {
    const modules = [...this.projects.loaded.values()].flatMap((l) => l.project.modules);
    const compiled = new Set(folders.map(normal));
    const dirs = modules.filter((m) => [...(m.folders.otherClasses ?? []), ...(m.folders.otherTestClasses ?? [])].some((f) => compiled.has(normal(f)))).map((m) => m.dir);
    this.projects.log.info(`Java: jpm compiled ${folders.join(", ")}`);
    if (dirs.length === 0) return this.projects.log.warn("Java: no module has these folders of classes");
    const java = vscode.extensions.getExtension<JavaApi>(JAVA);
    if (!java?.isActive) return;
    await java.exports.serverReady?.();
    if (java.exports.serverMode !== undefined && java.exports.serverMode !== "Standard") return;
    this.projects.log.info(`Java: reading the classes of ${dirs.join(", ")}`);
    await vscode.commands.executeCommand("java.projectConfiguration.update", dirs.map((d) => vscode.Uri.file(d)));
    this.checkSoon();
  }

  private checkSoon(): void {
    for (const millis of REREAD_MILLIS) setTimeout(() => void this.checkAgain(), millis).unref();
  }

  /** Java looks at open files again only when they are edited, not when the classes they use change. */
  private async checkAgain(): Promise<void> {
    const open = vscode.workspace.textDocuments.filter((d) => d.languageId === "java" && !d.isClosed && this.projects.rootOf(d.uri.fsPath));
    for (const { uri } of open) {
      try {
        await vscode.commands.executeCommand("java.execute.workspaceCommand", "java.project.refreshDiagnostics", uri.toString(), "thisFile", false);
      } catch (e) {
        this.projects.log.debug(`Java support: ${e}`);
      }
    }
  }

  /** Writes the files of all modules, or of those in the folders `only`, and tells the Java extension what changed. */
  private async update(only?: Set<string>): Promise<void> {
    const all = [...this.projects.loaded.values()].filter((l) =>
      vscode.workspace.getConfiguration("jpm", vscode.Uri.file(l.root)).get<boolean>("java.enabled", true),
    );
    const names = (this.names = uniqueNames(all.map((l) => ({ root: l.root, name: l.project.name, modules: l.project.modules.map((m) => m.name) }))));
    const created: string[] = [];
    const changed: string[] = [];
    const files = listing();
    if (!only) this.replacing = replacing(all);
    for (const l of all) {
      const written: string[] = [];
      const list = isSince(l.jpmVersion, SHARING_SINCE) ? files : undefined;
      for (const m of l.project.modules) {
        if (only && !only.has(m.dir)) continue;
        const outcome = write(m.dir, describe(m, l.classpaths[m.name], names.get(l.root)!, list));
        if (outcome === "foreign") this.projects.log.warn(`${m.dir} has a .project or .classpath that jpm did not write: Java support leaves it alone`);
        if (outcome === "created") created.push(m.dir);
        if (outcome === "changed") changed.push(m.dir);
        if (outcome === "created" || outcome === "changed") written.push(m.dir);
      }
      if (written.length > 0) await this.keepOutOfGit(l.root);
    }
    if (only && created.length + changed.length === 0) return;
    const java = vscode.extensions.getExtension<JavaApi>(JAVA);
    if (!java || all.length === 0) return;
    const wasActive = java.isActive;
    const api = await java.activate();
    if (!wasActive && created.length + changed.length === 0) return this.askAboutJdks(api, all);
    await api.serverReady?.();
    if (api.serverMode !== undefined && api.serverMode !== "Standard") return;
    const unknown = await this.unknown(created);
    if (unknown.length > 0) {
      this.projects.log.info(`Java: importing ${unknown.join(", ")}`);
      await vscode.commands.executeCommand("java.execute.workspaceCommand", "java.project.import");
    }
    if (changed.length > 0) {
      this.projects.log.info(`Java: updating ${changed.join(", ")}`);
      await vscode.commands.executeCommand("java.projectConfiguration.update", changed.map((d) => vscode.Uri.file(d)));
      if (only) this.checkSoon();
    }
    this.askAboutJdks(api, all);
  }

  /** Those of `dirs` the Java extension did not find by itself while it started. */
  private async unknown(dirs: string[]): Promise<string[]> {
    if (dirs.length === 0) return [];
    const known = await vscode.commands.executeCommand<string[] | undefined>("java.execute.workspaceCommand", "java.project.getAll");
    const paths = new Set((known ?? []).map((uri) => normal(vscode.Uri.parse(uri).fsPath)));
    return dirs.filter((d) => !paths.has(normal(d)));
  }

  /** The question stays open until somebody answers it, so nothing waits for it. */
  private askAboutJdks(api: JavaApi, all: Loaded[]): void {
    if (this.asking) return;
    this.asking = true;
    void this.checkJdks(api, all)
      .catch((e) => this.projects.log.error(`Java support: ${e}`))
      .finally(() => (this.asking = false));
  }

  /** Java starts programs with the JDK the Java extension knows for a release, which should be the one jpm builds with. */
  private async checkJdks(api: JavaApi, all: Loaded[]): Promise<void> {
    await api.serverReady?.();
    const wanted = new Map<string, string>();
    for (const m of all.flatMap((l) => l.project.modules)) if (m.jdk.home) wanted.set(environment(m.jdk.release), m.jdk.home);
    const settings = vscode.workspace.getConfiguration("java.configuration");
    for (const [name, home] of wanted) {
      const runtimes = settings.get<{ name: string; path: string; default?: boolean }[]>("runtimes") ?? [];
      const module = all.flatMap((l) => l.project.modules).find((m) => environment(m.jdk.release) === name);
      if (!module || runtimes.some((r) => r.name === name) || this.state.get(`jdk.${name}`)) continue;
      const used = await this.jdkInUse(api, module.dir);
      if (used === undefined || releaseOf(used) === releaseOf(home)) continue;
      const choice = await vscode.window.showInformationMessage(
        `VS Code runs this project's Java with another JDK than jpm (${used}). Use ${home} for ${name}? This is added to your user settings.`,
        "Use jpm's JDK",
        "Never",
      );
      if (choice === "Never") await this.state.update(`jdk.${name}`, "never");
      if (choice === "Use jpm's JDK") {
        const global = settings.inspect<unknown[]>("runtimes")?.globalValue ?? [];
        await settings.update("runtimes", [...global, { name, path: home }], vscode.ConfigurationTarget.Global);
      }
    }
  }

  private async jdkInUse(api: JavaApi, dir: string): Promise<string | undefined> {
    const key = "org.eclipse.jdt.ls.core.vm.location";
    try {
      const value = (await api.getProjectSettings?.(vscode.Uri.file(dir).toString(), [key]))?.[key];
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }

  /** Lists the files in the clone's own `.git/info/exclude`, unless the project ignores or tracks them already. */
  private async keepOutOfGit(root: string): Promise<void> {
    try {
      await run("git", ["check-ignore", "-q", "--no-index", ".classpath"], { cwd: root });
      return;
    } catch (e) {
      if ((e as { code?: unknown }).code !== 1) return;
    }
    const { stdout: top } = await run("git", ["rev-parse", "--show-prefix"], { cwd: root });
    const { stdout: path } = await run("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: root });
    const file = resolve(root, path.trim());
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const prefix = top.trim();
    const lines = IGNORED.map((name) => `/${prefix}**${name}`).filter((line) => !text.split(/\r?\n/).includes(line));
    if (lines.length === 0) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}# ${MARKER}\n${lines.join("\n")}\n`);
  }
}

function replacing(all: Loaded[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const { dir, folders } of all.filter((l) => isSince(l.jpmVersion, SHARING_SINCE)).flatMap((l) => l.project.modules)) {
    for (const folder of [folders.sources, folders.resources].filter((f) => f.length > 1).flat().map(normal)) out.set(folder, (out.get(folder) ?? new Set()).add(dir));
  }
  return out;
}

export type Outcome = "same" | "created" | "changed" | "foreign";

/**
 * Writes a module's files, unless somebody else's are there. The Java extension rewrites them in its own style, so what
 * was written last is kept beside them, and only a difference to that is a change.
 */
export function write(dir: string, files: Map<string, string>): Outcome {
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
  const project = read(".project");
  if (project === undefined ? existsSync(join(dir, ".classpath")) : !project.includes(MARKER)) return "foreign";
  const record = JSON.stringify([...files]);
  const complete = [...files.keys()].every((name) => existsSync(join(dir, name)));
  if (complete && read(RECORD) === record) return "same";
  for (const name of OPTIONAL) if (!files.has(name)) rmSync(join(dir, name), { force: true });
  for (const [name, text] of [...files, [RECORD, record] as const]) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return project === undefined ? "created" : "changed";
}

function normal(path: string): string {
  const out = path.replace(/[\\/]+$/, "");
  return process.platform === "win32" ? out.toLowerCase() : out;
}

function releaseOf(home: string): string {
  const file = join(home, "release");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  return /JAVA_VERSION="(?:1\.)?(\d+)/.exec(text)?.[1] ?? home;
}
