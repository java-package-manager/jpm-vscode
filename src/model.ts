export type Scope = "compile" | "provided" | "runtime" | "test";

export interface Script {
  name: string;
  run: string;
  kind: string;
}

export interface Package {
  id: string;
  kind: string;
  version?: string;
  scope?: Scope;
  module?: string;
  jars: string[];
  classes?: string;
  sources?: string;
  dependencies: string[];
}

export interface Dependency {
  key: string;
  kind: string;
  scope: string;
  spec: string;
  resolved?: string;
  module?: string;
}

export interface ModuleSplit {
  name: string;
  modulePath: string[];
  classPath: string[];
  options: string[];
  automatic?: string[];
}

export interface Module {
  name: string;
  version: string;
  dir: string;
  relativeDir: string;
  main: Record<string, string>;
  folders: {
    sources: string[];
    resources: string[];
    tests: string[];
    testResources: string[];
    generatedSources: string[];
    exclude: string[];
    otherClasses?: string[];
    otherTestClasses?: string[];
  };
  jdk: { spec?: string; home?: string; release: number; error?: string };
  dependencies: Dependency[];
  packages: Package[];
  scripts: Script[];
  modulePath?: ModuleSplit;
  javacArgs?: string[];
}

export interface Project {
  dir: string;
  name: string;
  version?: string;
  workspace: boolean;
  scripts: Script[];
  modules: Module[];
}

export interface Classpaths {
  processor: Package[];
}

export interface ExtensionCommand {
  name: string;
  description?: string;
  aliases: string[];
  options: { name: string; argument?: string; description?: string }[];
}

export interface Extension {
  id: string;
  version?: string;
  source: "project" | "global";
  commands: ExtensionCommand[];
  settings?: { file: string; schema: string };
}

export interface Loaded {
  root: string;
  jpmVersion: string;
  project: Project;
  classpaths: Record<string, Classpaths>;
  extensions: Extension[];
}

export interface Problem {
  message: string;
  hint?: string;
  location?: { file: string; line?: number; column?: number };
}

/** Whether `version` is `major.minor` or newer. */
export function isSince(version: string, [major, minor]: readonly [number, number]): boolean {
  const [a = 0, b = 0] = version.split(".").map((n) => Number.parseInt(n, 10));
  return a > major || (a === major && b >= minor);
}
