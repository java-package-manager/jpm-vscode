import { existsSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import * as vscode from "vscode";
import type { Module } from "./model.ts";
import type { Projects } from "./projects.ts";
import { moduleTasks, projectTasks, type JpmTask } from "./tasklist.ts";

const MATCHERS = ["$jpm-javac", "$jpm-manifest"];

interface Definition extends vscode.TaskDefinition {
  args: string[];
  dir?: string;
}

/** jpm's commands as VS Code tasks, in **Terminal | Run Task** and for `tasks.json`. */
export class Tasks implements vscode.TaskProvider {
  private readonly projects: Projects;

  constructor(projects: Projects) {
    this.projects = projects;
  }

  provideTasks(): vscode.Task[] {
    return [...this.projects.loaded.values()].flatMap((l) => {
      const { project } = l;
      const own = projectTasks(l, hasTests).flatMap((g) => g.tasks);
      const modules = project.workspace ? project.modules.flatMap((m) => moduleTasks(m, hasTests(m)).map((t) => ({ ...t, label: `${m.name}: ${t.label}` }))) : [];
      return [...own, ...modules].map((t) => this.task(t));
    });
  }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    const { args, dir } = task.definition as Definition;
    const folder = typeof task.scope === "object" ? task.scope : vscode.workspace.workspaceFolders?.[0];
    if (!folder || !Array.isArray(args)) return undefined;
    return this.create(task.definition as Definition, folder, task.name, args, resolve(folder.uri.fsPath, dir ?? ""));
  }

  task(t: JpmTask, env?: Record<string, string>): vscode.Task {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(t.dir));
    const dir = folder ? relative(folder.uri.fsPath, t.dir).replaceAll("\\", "/") : t.dir;
    const definition: Definition = { type: "jpm", args: t.args, ...(dir ? { dir } : {}) };
    const task = this.create(definition, folder ?? vscode.TaskScope.Workspace, t.label, t.args, t.dir, env);
    task.detail = t.hint;
    return task;
  }

  private create(definition: Definition, scope: vscode.WorkspaceFolder | vscode.TaskScope.Workspace, name: string, args: string[], cwd: string, env?: Record<string, string>): vscode.Task {
    const exe = this.projects.executable() ?? "jpm";
    const task = new vscode.Task(definition, scope, name, "jpm", new vscode.ProcessExecution(exe, args, { cwd, env }), MATCHERS);
    const command = args[0] ?? "";
    if (command === "build") task.group = vscode.TaskGroup.Build;
    if (command === "test" || command === "check") task.group = vscode.TaskGroup.Test;
    if (command === "clean") task.group = vscode.TaskGroup.Clean;
    task.isBackground = command === "dev";
    return task;
  }
}

export function hasTests(m: Module): boolean {
  return m.folders.tests.some((d) => existsSync(d) && readdirSync(d).length > 0);
}
