import { basename } from "node:path";
import * as vscode from "vscode";
import { LanguageClient, RevealOutputChannelOn, State, TransportKind } from "vscode-languageclient/node";
import { MANIFEST } from "./find.ts";
import { wantedAt } from "./manifest.ts";
import type { Loaded } from "./model.ts";
import type { Projects } from "./projects.ts";

const SINCE = [0, 35] as const;

/** Runs one `jpm lsp` for each project, and a new one when jpm or the project's extensions change. */
export class LanguageServers implements vscode.Disposable {
  private readonly projects: Projects;
  private readonly output: vscode.LogOutputChannel;
  private readonly clients = new Map<string, { client: LanguageClient; key: string }>();
  private readonly compiled = new vscode.EventEmitter<string[]>();
  /** The folders of Kotlin, Groovy or Scala classes that `jpm lsp` made anew. */
  readonly onDidCompile = this.compiled.event;
  private queue: Promise<void> = Promise.resolve();

  constructor(projects: Projects) {
    this.projects = projects;
    this.output = vscode.window.createOutputChannel("jpm Language Server", { log: true });
  }

  sync(restart = false): Promise<void> {
    this.queue = this.queue.then(() => this.update(restart)).catch((e) => this.projects.log.error(`language server: ${e}`));
    return this.queue;
  }

  get running(): string[] {
    return [...this.clients].filter(([, c]) => c.client.state === State.Running).map(([root]) => root);
  }

  dispose(): void {
    for (const { client } of this.clients.values()) void client.stop().catch(() => {});
    this.output.dispose();
    this.compiled.dispose();
  }

  private async update(restart: boolean): Promise<void> {
    const exe = this.projects.executable();
    const enabled = vscode.workspace.getConfiguration("jpm").get<boolean>("languageServer.enabled", true);
    const wanted = new Map<string, string>();
    if (exe && enabled) {
      for (const root of this.projects.roots) {
        const loaded = this.projects.loaded.get(root);
        if (!loaded || hasServer(loaded.jpmVersion)) wanted.set(root, `${exe} ${loaded ? key(loaded) : ""}`);
      }
    }
    for (const [root, { client, key: old }] of [...this.clients]) {
      const now = wanted.get(root);
      if (!restart && now !== undefined && (now === old || !this.projects.loaded.has(root))) continue;
      this.clients.delete(root);
      await client.stop().catch(() => {});
    }
    for (const [root, now] of wanted) {
      if (this.clients.has(root)) continue;
      const client = this.create(exe!, root);
      this.clients.set(root, { client, key: now });
      client.onNotification("jpm/classesChanged", ({ folders }: { folders: string[] }) => this.compiled.fire(folders));
      await client.start().catch((e) => this.projects.log.error(`jpm lsp in ${root}: ${e}`));
    }
  }

  private create(exe: string, root: string): LanguageClient {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
    return new LanguageClient(
      "jpm",
      "jpm Language Server",
      { command: exe, args: ["lsp"], transport: TransportKind.stdio, options: { cwd: root, shell: /\.cmd$/i.test(exe) } },
      {
        documentSelector: [{ scheme: "file", pattern: new vscode.RelativePattern(root, "**/*") as never }],
        workspaceFolder: { uri: vscode.Uri.file(root), name: folder?.name ?? root, index: folder?.index ?? 0 },
        initializationOptions: { otherClasses: vscode.workspace.getConfiguration("jpm", vscode.Uri.file(root)).get<boolean>("java.enabled", true) },
        outputChannel: this.output,
        revealOutputChannelOn: RevealOutputChannelOn.Never,
        middleware: {
          provideCompletionItem: (doc, at, context, token, next) => (usesSchema(doc) || isVersion(doc, at) ? [] : next(doc, at, context, token)),
          provideHover: (doc, at, token, next) => (usesSchema(doc) ? undefined : next(doc, at, token)),
        },
      },
    );
  }
}

/** Whether VS Code's own JSON support helps in the document already, from the schema its `"$schema"` names. */
export function usesSchema(doc: vscode.TextDocument): boolean {
  return isManifest(doc) && namesSchema(doc);
}

/** Whether the document says with a `"$schema"` line what describes it. */
export function namesSchema(doc: vscode.TextDocument): boolean {
  return /^\s*"\$schema"\s*:/m.test(doc.getText());
}

/** Versions come from the repositories (completion.ts); jpm's server knows only those in its cache. */
function isVersion(doc: vscode.TextDocument, at: vscode.Position): boolean {
  return isManifest(doc) && wantedAt(doc.getText(), doc.offsetAt(at))?.what === "version";
}

function isManifest(doc: vscode.TextDocument): boolean {
  return basename(doc.uri.fsPath) === MANIFEST;
}

function hasServer(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map((n) => Number.parseInt(n, 10));
  return major > SINCE[0] || minor >= SINCE[1];
}

function key(loaded: Loaded): string {
  return [loaded.jpmVersion, ...loaded.extensions.map((e) => `${e.id}@${e.version}`)].join(" ");
}
