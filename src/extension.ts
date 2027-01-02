import * as vscode from "vscode";
import { registerCommands } from "./commands.ts";
import { DependencyCompletion, Repositories } from "./completion.ts";
import { DevDebugger } from "./dev.ts";
import { MANIFEST } from "./find.ts";
import { JavaSupport } from "./java.ts";
import { Projects } from "./projects.ts";
import { LanguageServers } from "./server.ts";
import { SettingsSchemas } from "./settings.ts";
import { Tasks } from "./tasks.ts";
import { ProjectView } from "./view.ts";

/** What other extensions, and the tests, can use. */
export interface Api {
  projects: Projects;
  servers: LanguageServers;
  /** Resolves when the projects are loaded and the Java extension and language servers know them. */
  ready(): Promise<void>;
}

export function activate(context: vscode.ExtensionContext): Api {
  const version = String(context.extension.packageJSON.version);
  const log = vscode.window.createOutputChannel("jpm", { log: true });
  const projects = new Projects(log, version);
  const servers = new LanguageServers(projects);
  const java = new JavaSupport(projects, context.globalState);
  const tasks = new Tasks(projects);
  const dev = new DevDebugger(tasks, java);
  const repositories = new Repositories(projects, version);
  const manifests: vscode.DocumentSelector = { scheme: "file", pattern: `**/${MANIFEST}` };

  context.subscriptions.push(
    log,
    projects,
    servers,
    repositories,
    java,
    projects.onDidChange(() => {
      void java.sync();
      void servers.sync();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("jpm.languageServer")) void servers.sync();
      if (e.affectsConfiguration("jpm.java")) void java.sync();
    }),
    servers.onDidCompile((dirs) => void java.refresh(dirs)),
    new SettingsSchemas(projects),
    dev,
    vscode.tasks.registerTaskProvider("jpm", tasks),
    vscode.window.createTreeView("jpm.projects", { treeDataProvider: new ProjectView(projects), showCollapseAll: true }),
    vscode.languages.registerCompletionItemProvider(manifests, new DependencyCompletion(repositories, log), '"', ":", "."),
    ...registerCommands(projects, tasks, servers, repositories, dev),
  );
  const first = projects.reload();
  return {
    projects,
    servers,
    ready: async () => {
      await first;
      await Promise.all([java.sync(), servers.sync()]);
    },
  };
}
