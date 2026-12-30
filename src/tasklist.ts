import { basename } from "node:path";
import type { Extension, ExtensionCommand, Loaded, Module } from "./model.ts";

/** A jpm command somebody can run: `jpm <args>` in `dir`. */
export interface JpmTask {
  label: string;
  args: string[];
  hint?: string;
  dir: string;
}

export interface TaskGroup {
  name: string;
  tasks: JpmTask[];
}

/** The commands that can run for a whole project, the same ones jpm for IntelliJ IDEA offers. */
export function projectTasks(loaded: Loaded, hasTests: (m: Module) => boolean): TaskGroup[] {
  const { project, extensions } = loaded;
  const dir = project.dir;
  const task = (hint: string, ...args: string[]): JpmTask => ({ label: args.join(" "), args, hint, dir });
  const runnable = project.modules.filter((m) => Object.keys(m.main).length > 0);
  const only = runnable.length === 1 ? runnable[0] : undefined;
  const groups: TaskGroup[] = [
    {
      name: "Lifecycle",
      tasks: [
        task("compile and package the jars", "build"),
        ...(project.modules.some(hasTests) ? [task("run the tests", "test")] : []),
        ...(only ? runTasks(only) : []),
        task("every check, then the tests, as in CI", "check"),
        task("remove build output", "clean"),
      ],
    },
    {
      name: "Build",
      tasks: [
        task("with the release profile", "build", "--release"),
        task("with the runtime dependencies", "build", "--bundle"),
        ...(runnable.length > 0 ? [task("GraalVM native executable", "build", "--native")] : []),
      ],
    },
    {
      name: "Dependencies",
      tasks: [
        task("resolve and download", "install"),
        task("newest versions within the ranges", "update"),
        task("show newer versions, changing nothing", "update", "--check"),
        task("known vulnerabilities", "audit"),
      ],
    },
  ];
  for (const e of extensions) groups.push({ name: basename(e.id), tasks: extensionTasks(e, dir) });
  const scripts = [...new Set([...project.scripts, ...(project.workspace ? [] : project.modules.flatMap((m) => m.scripts))].map((s) => s.name))];
  groups.push({ name: "Scripts", tasks: scripts.map((s) => ({ label: s, args: ["run", s], hint: `jpm run ${s}`, dir })) });
  return groups.filter((g) => g.tasks.length > 0);
}

/** The commands of one module of a workspace, run in its folder: jpm then works on that module only. */
export function moduleTasks(m: Module, hasTests: boolean): JpmTask[] {
  const task = (...args: string[]): JpmTask => ({ label: args.join(" "), args, dir: m.dir });
  return [task("build"), ...(hasTests ? [task("test")] : []), ...runTasks(m), ...m.scripts.map((s) => ({ ...task("run", s.name), hint: s.run }))];
}

/** Whether the task runs a program and starts it again when its code changes. */
export function isDev(task: JpmTask): boolean {
  return task.args[0] === "dev";
}

export function runTasks(m: Module): (JpmTask & { main: string })[] {
  return Object.entries(m.main).flatMap(([name, main]) => {
    const entry = name === "main" ? [] : [name];
    return [
      { label: ["start", ...entry].join(" "), args: ["start", ...entry], hint: main, dir: m.dir, main },
      { label: ["dev", ...entry].join(" "), args: ["dev", ...entry], hint: "run and reload on changes", dir: m.dir, main },
    ];
  });
}

function extensionTasks(e: Extension, dir: string): JpmTask[] {
  const task = (c: ExtensionCommand, hint: string | undefined, ...more: string[]): JpmTask => {
    const args = [...c.name.split(" ").filter(Boolean), ...more];
    return { label: args.join(" "), args, hint, dir };
  };
  return e.commands.flatMap((c) => {
    const all = c.options.find((o) => o.name === "--all" && !o.argument);
    return [task(c, c.description), ...(all ? [task(c, all.description, "--all")] : [])];
  });
}
