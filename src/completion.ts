import { dirname } from "node:path";
import * as vscode from "vscode";
import { wantedAt } from "./manifest.ts";
import type { Projects } from "./projects.ts";
import { JpmApi } from "./rpc.ts";

const IDLE = 60_000;

/** Asks the repositories through one `jpm api`, which ends after a minute without questions. */
export class Repositories implements vscode.Disposable {
  private readonly projects: Projects;
  private readonly version: string;
  private api?: Promise<JpmApi>;
  private timer?: NodeJS.Timeout;

  constructor(projects: Projects, version: string) {
    this.projects = projects;
    this.version = version;
  }

  async search(query: string, signal?: AbortSignal): Promise<{ key: string; latest?: string }[]> {
    return (await this.ask<{ results: { key: string; latest?: string }[] }>("dependencies/search", { query, limit: 50 }, signal)).results;
  }

  async versions(key: string, dir: string | undefined, signal?: AbortSignal): Promise<{ versions: string[]; latest?: string }> {
    const answer = await this.ask<{ versions: Record<string, { versions: string[]; latest?: string }> }>("dependencies/versions", { keys: [key], dir }, signal);
    return answer.versions[key] ?? { versions: [] };
  }

  dispose(): void {
    clearTimeout(this.timer);
    void this.api?.then((a) => a.close()).catch(() => {});
    this.api = undefined;
  }

  private async ask<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    const exe = this.projects.executable();
    if (!exe) throw new Error("jpm is not installed");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.dispose(), IDLE);
    const cwd = this.projects.roots[0] ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    this.api ??= JpmApi.start(exe, cwd, this.version, (l) => this.projects.log.debug(l));
    try {
      return await (await this.api).request<T>(method, params, signal);
    } catch (e) {
      this.dispose();
      throw e;
    }
  }
}

/** Completes the packages and versions of `"runtime"`, `"dev"` and `"test"` from the repositories. */
export class DependencyCompletion implements vscode.CompletionItemProvider {
  private readonly repositories: Repositories;
  private readonly log: vscode.LogOutputChannel;

  constructor(repositories: Repositories, log: vscode.LogOutputChannel) {
    this.repositories = repositories;
    this.log = log;
  }

  async provideCompletionItems(doc: vscode.TextDocument, at: vscode.Position, token: vscode.CancellationToken): Promise<vscode.CompletionList | undefined> {
    const wanted = wantedAt(doc.getText(), doc.offsetAt(at));
    if (!wanted || (wanted.what === "key" && wanted.typed.length < 3)) return undefined;
    const abort = new AbortController();
    const stop = token.onCancellationRequested(() => abort.abort());
    const range = new vscode.Range(doc.positionAt(wanted.from), doc.positionAt(wanted.to));
    try {
      if (wanted.what === "version") {
        const { versions, latest } = await this.repositories.versions(wanted.key, dirname(doc.uri.fsPath), abort.signal);
        return new vscode.CompletionList(versions.toReversed().map((v, i) => versionItem(v, i, v === latest, range)));
      }
      const found = await this.repositories.search(wanted.typed, abort.signal);
      const hasValue = /^\s*:/.test(doc.getText().slice(wanted.to));
      return new vscode.CompletionList(
        found.map((f) => keyItem(f.key, f.latest, range, hasValue, wanted.typed)),
        true,
      );
    } catch (e) {
      this.log.debug(`completion: ${e}`);
      return undefined;
    } finally {
      stop.dispose();
    }
  }
}

function versionItem(version: string, index: number, latest: boolean, range: vscode.Range): vscode.CompletionItem {
  const item = new vscode.CompletionItem({ label: `^${version}`, description: latest ? "latest" : undefined }, vscode.CompletionItemKind.Value);
  item.insertText = `"^${version}"`;
  item.filterText = `"^${version} ${version}"`;
  item.sortText = String(index).padStart(5, "0");
  item.preselect = latest;
  item.range = range;
  return item;
}

function keyItem(key: string, latest: string | undefined, range: vscode.Range, hasValue: boolean, typed: string): vscode.CompletionItem {
  const item = new vscode.CompletionItem({ label: key, description: latest }, vscode.CompletionItemKind.Module);
  item.insertText = hasValue || !latest ? `"${key}"` : `"${key}": "^${latest}"`;
  item.filterText = `"${typed} ${key}"`;
  item.range = range;
  return item;
}
