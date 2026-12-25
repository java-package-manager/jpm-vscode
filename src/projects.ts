import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import * as vscode from "vscode";
import { findJpm, findRoots, isImportable, MANIFEST } from "./find.ts";
import type { Classpaths, Extension, Loaded, Project } from "./model.ts";
import { JpmApi, JpmError } from "./rpc.ts";

const LOCKFILE = "project.lock";

/** The jpm projects of the window, loaded by jpm and loaded again when their files change. */
export class Projects implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  readonly log: vscode.LogOutputChannel;
  roots: string[] = [];
  readonly loaded = new Map<string, Loaded>();
  readonly errors = new Map<string, string>();
  private readonly prints = new Map<string, string>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly version: string;
  private running?: Promise<void>;
  private again = false;
  private stale = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(log: vscode.LogOutputChannel, version: string) {
    this.log = log;
    this.version = version;
    for (const name of [MANIFEST, LOCKFILE]) {
      const watcher = vscode.workspace.createFileSystemWatcher(`**/${name}`);
      const touched = (uri: vscode.Uri) => this.touched(uri.fsPath);
      this.subscriptions.push(watcher, watcher.onDidChange(touched), watcher.onDidCreate(touched), watcher.onDidDelete(touched));
    }
    this.subscriptions.push(
      this.changed,
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.reload()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("jpm.path")) void this.reload();
      }),
    );
  }

  executable(): string | undefined {
    return findJpm(vscode.workspace.getConfiguration("jpm").get<string>("path", ""));
  }

  /** The project `path` is in. */
  rootOf(path: string): string | undefined {
    return this.roots.find((r) => isWithin(r, path));
  }

  /** Loads the projects again: all of them, or those whose files are not the ones jpm read last. */
  reload(onlyChanged = false): Promise<void> {
    for (const root of onlyChanged ? this.roots.filter((r) => this.fingerprint(r) !== this.prints.get(r)) : this.roots) this.stale.add(root);
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const s of this.subscriptions) s.dispose();
  }

  private touched(path: string): void {
    if (/[\\/](\.cache|node_modules|dist|target)[\\/]/.test(path)) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.reload(true), 400);
  }

  private async run(): Promise<void> {
    do {
      this.again = false;
      const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
      const roots = [...new Set(folders.flatMap((f) => findRoots(f)))];
      const load = roots.filter((r) => this.stale.has(r) || !this.roots.includes(r));
      this.stale.clear();
      for (const gone of this.roots.filter((r) => !roots.includes(r))) {
        this.loaded.delete(gone);
        this.errors.delete(gone);
        this.prints.delete(gone);
      }
      this.roots = roots;
      const exe = this.executable();
      await this.setContext(folders, exe);
      if (load.length > 0 && exe) {
        const options = { location: { viewId: "jpm.projects" } };
        const title = load.length === 1 ? "$(sync~spin) Loading jpm project" : `$(sync~spin) Loading ${load.length} jpm projects`;
        const status = vscode.window.setStatusBarMessage(title);
        await vscode.window.withProgress(options, () => inTurns(load, 4, (root) => this.load(exe, root)));
        status.dispose();
      }
      this.changed.fire();
    } while (this.again);
  }

  private async load(exe: string, root: string): Promise<void> {
    const started = Date.now();
    let api: JpmApi | undefined;
    try {
      api = await JpmApi.start(exe, root, this.version, (line) => this.log.info(line));
      const project = await api.request<Project>("project/load", { dir: root, sources: true });
      const { modules } = await api.request<{ modules: Record<string, Classpaths> }>("project/classpaths", { dir: root });
      const extensions = api.methods.has("extensions/list")
        ? (await api.request<{ extensions: Extension[] }>("extensions/list", { dir: root })).extensions
        : [];
      this.loaded.set(root, { root, jpmVersion: api.jpmVersion, project, classpaths: modules, extensions });
      this.errors.delete(root);
      this.log.info(`loaded ${root} with jpm ${api.jpmVersion} in ${Date.now() - started} ms`);
    } catch (e) {
      const text = e instanceof JpmError ? e.text : String(e);
      this.errors.set(root, text);
      this.log.error(`${root}: ${text}`);
    } finally {
      api?.close();
      this.prints.set(root, this.fingerprint(root));
    }
  }

  private fingerprint(root: string): string {
    const hash = createHash("sha256");
    const dirs = [root, ...(this.loaded.get(root)?.project.modules.map((m) => m.dir) ?? [])];
    for (const file of [join(root, LOCKFILE), ...new Set(dirs.map((d) => join(d, MANIFEST)))]) {
      hash.update(file).update(existsSync(file) ? readFileSync(file) : "gone");
    }
    return hash.digest("hex");
  }

  private async setContext(folders: string[], exe: string | undefined): Promise<void> {
    const set = (key: string, value: boolean) => vscode.commands.executeCommand("setContext", key, value);
    await set("jpm.missing", exe === undefined);
    await set("jpm.hasProjects", exe !== undefined && this.roots.length > 0);
    await set("jpm.importable", folders.some(isImportable));
  }
}

export function isWithin(dir: string, path: string): boolean {
  const out = relative(dir, path);
  return out === "" || !(out === ".." || out.startsWith(`..${sep}`) || isAbsolute(out));
}

async function inTurns<T>(items: T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(width, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}
