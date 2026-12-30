import * as vscode from "vscode";
import type { JavaSupport } from "./java.ts";
import { Relay } from "./relay.ts";
import type { JpmTask } from "./tasklist.ts";
import type { Tasks } from "./tasks.ts";

const DEBUGGER = "vscjava.vscode-java-debug";
const RUN = "jpmDev";

interface Run {
  id: string;
  relay: Relay;
  task: JpmTask;
  execution?: vscode.TaskExecution;
  restarting: boolean;
}

/** Runs `jpm dev` with the Java debugger attached, to every JVM it starts. */
export class DevDebugger implements vscode.Disposable {
  private readonly tasks: Tasks;
  private readonly java: JavaSupport;
  private readonly runs = new Map<string, Run>();
  private readonly subscriptions: vscode.Disposable[];
  private count = 0;

  constructor(tasks: Tasks, java: JavaSupport) {
    this.tasks = tasks;
    this.java = java;
    this.subscriptions = [
      vscode.tasks.onDidEndTask((e) => {
        for (const run of this.runs.values()) if (run.execution === e.execution) void this.ended(run);
      }),
      vscode.debug.registerDebugAdapterTrackerFactory("java", {
        createDebugAdapterTracker: ({ configuration }) => {
          const run = this.runs.get(configuration[RUN]);
          return run && this.track(run);
        },
      }),
    ];
  }

  async start(task: JpmTask): Promise<void> {
    if (!vscode.extensions.getExtension(DEBUGGER)) throw new Error("this needs the extension Debugger for Java");
    const id = String(++this.count);
    const relay = await Relay.open(() => void this.attach(id));
    const run: Run = { id, relay, task, restarting: false };
    this.runs.set(id, run);
    try {
      run.execution = await this.launch(run);
    } catch (e) {
      this.finish(run);
      throw e;
    }
  }

  dispose(): void {
    for (const s of this.subscriptions) s.dispose();
    for (const run of this.runs.values()) this.finish(run);
  }

  /** Reloading classes in place would take the breakpoints out of them, so jpm starts the program again. */
  private launch({ task, relay }: Run): Thenable<vscode.TaskExecution> {
    const [command = "dev", ...rest] = task.args;
    const agent = `-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:${relay.jvmPort}`;
    const options = [process.env.JPM_JVM_ARGS, agent].filter(Boolean).join(" ");
    return vscode.tasks.executeTask(this.tasks.task({ ...task, label: `debug ${task.label}`, args: [command, "--restart", ...rest] }, { JPM_JVM_ARGS: options }));
  }

  /** A debugger that is told to leave a program that still runs was stopped or restarted by the user, and the program is too. */
  private track(run: Run): vscode.DebugAdapterTracker {
    let over = false;
    return {
      onDidSendMessage: (m) => {
        if (m.event === "terminated") over = true;
      },
      onWillReceiveMessage: (m) => {
        if (m.command !== "disconnect" || over) return;
        run.restarting = m.arguments?.restart === true;
        run.execution?.terminate();
      },
    };
  }

  private async attach(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (!run || run.restarting) return;
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(run.task.dir));
    const started = await vscode.debug.startDebugging(folder, {
      type: "java",
      name: `jpm ${run.task.label}`,
      request: "attach",
      hostName: "127.0.0.1",
      port: run.relay.debuggerPort,
      timeout: 60_000,
      projectName: this.java.projectName(run.task.dir),
      internalConsoleOptions: "neverOpen",
      [RUN]: id,
    });
    if (!started) run.execution?.terminate();
  }

  /** VS Code's Restart button attaches the same configuration again, to the program this then starts. */
  private async ended(run: Run): Promise<void> {
    if (!run.restarting) return this.finish(run);
    run.execution = await this.launch(run);
    run.restarting = false;
  }

  private finish(run: Run): void {
    this.runs.delete(run.id);
    run.relay.close();
  }
}
