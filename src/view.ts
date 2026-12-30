import { join } from "node:path";
import * as vscode from "vscode";
import { MANIFEST } from "./find.ts";
import type { Dependency, Loaded, Module, Package } from "./model.ts";
import type { Projects } from "./projects.ts";
import { hasTests } from "./tasks.ts";
import { isDev, moduleTasks, projectTasks, type JpmTask } from "./tasklist.ts";

/** A line of the view: what it shows, and the lines below it, made when it is opened. */
export class Node extends vscode.TreeItem {
  children?: () => Node[];
  dir?: string;
  key?: string;
  task?: JpmTask;
}

/** The jpm view: each project with its tasks, modules and dependencies. */
export class ProjectView implements vscode.TreeDataProvider<Node> {
  private readonly projects: Projects;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(projects: Projects) {
    this.projects = projects;
    projects.onDidChange(() => this.changed.fire());
  }

  getTreeItem(node: Node): vscode.TreeItem {
    return node;
  }

  getChildren(node?: Node): Node[] {
    if (node) return node.children?.() ?? [];
    if (!this.projects.executable()) return [];
    const roots = this.projects.roots.map((root) => this.root(root));
    for (const r of roots) if (roots.length === 1) r.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
    return roots;
  }

  private root(root: string): Node {
    const loaded = this.projects.loaded.get(root);
    const error = this.projects.errors.get(root);
    const name = loaded?.project.name ?? vscode.workspace.asRelativePath(root);
    const node = line(name, error ? "warning" : "package", () => {
      const problem = error ? [line(error, "error")] : [];
      for (const p of problem) {
        p.tooltip = error;
        p.command = { command: "jpm.showLog", title: "Show Log" };
      }
      return [...problem, ...(loaded ? this.inside(loaded) : [])];
    });
    node.id = root;
    node.description = loaded?.project.version;
    node.contextValue = "module";
    node.dir = root;
    return node;
  }

  private inside(loaded: Loaded): Node[] {
    const { project } = loaded;
    const tasks = line("Tasks", "checklist", () => projectTasks(loaded, hasTests).map((g) => line(g.name, undefined, () => g.tasks.map(taskLine))));
    if (!project.workspace) return [tasks, ...project.modules.map(dependencies)];
    return [
      tasks,
      ...project.modules.map((m) => {
        const node = line(m.name, "symbol-module", () => [line("Tasks", "checklist", () => moduleTasks(m, hasTests(m)).map(taskLine)), dependencies(m)]);
        node.description = m.relativeDir;
        node.contextValue = "module";
        node.dir = m.dir;
        return node;
      }),
    ];
  }
}

function line(label: string, icon?: string, children?: () => Node[]): Node {
  const node = new Node(label, children ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
  if (icon) node.iconPath = new vscode.ThemeIcon(icon);
  node.children = children;
  return node;
}

function taskLine(task: JpmTask): Node {
  const node = line(task.label, "gear");
  node.description = task.hint;
  node.tooltip = `jpm ${task.args.join(" ")}`;
  node.contextValue = isDev(task) ? "task.dev" : "task";
  node.task = task;
  return node;
}

function dependencies(m: Module): Node {
  const packages = new Map(m.packages.map((p) => [p.id, p]));
  const node = line("Dependencies", "library", () => m.dependencies.map((d) => declared(d, m, packages)));
  node.contextValue = "dependencies";
  node.dir = m.dir;
  return node;
}

function declared(d: Dependency, m: Module, packages: Map<string, Package>): Node {
  const node = packageLine(d.key, d.resolved ?? d.spec, m, packages, new Set());
  node.description = [d.resolved ?? d.spec, d.scope === "runtime" ? "" : d.scope].filter(Boolean).join("  ");
  node.tooltip = `${d.key}: ${d.spec}`;
  node.contextValue = "dependency";
  return node;
}

function packageLine(id: string, version: string | undefined, m: Module, packages: Map<string, Package>, above: Set<string>): Node {
  const below = above.has(id) ? [] : (packages.get(id)?.dependencies ?? []);
  const path = new Set(above).add(id);
  const node = line(
    id,
    id.startsWith("workspace:") ? "symbol-module" : "symbol-package",
    below.length === 0 ? undefined : () => below.map((next) => packageLine(next, packages.get(next)?.version, m, packages, path)),
  );
  node.description = version;
  node.contextValue = "package";
  node.dir = m.dir;
  node.key = id;
  return node;
}

export function manifestOf(dir: string): vscode.Uri {
  return vscode.Uri.file(join(dir, MANIFEST));
}
