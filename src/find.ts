import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const MANIFEST = "project.jsonc";
const SKIPPED = new Set(["node_modules", "build", "dist", "target", "out", "bin"]);
const BUILD_FILES = ["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"];

export function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isRunnable(path: string): boolean {
  if (!isFile(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The jpm to run: the configured one, then `$JPM_HOME/bin`, `~/.jpm/bin` and `PATH`, as jpm's own client looks for it. */
export function findJpm(configured: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  const wanted = configured.trim().replace(/^~(?=[/\\])/, home);
  if (wanted) return isFile(wanted) ? wanted : undefined;
  const names = process.platform === "win32" ? ["jpm.exe", "jpm.cmd"] : ["jpm"];
  const dirs = [join(env.JPM_HOME || join(home, ".jpm"), "bin"), ...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)];
  return dirs.flatMap((d) => names.map((n) => join(d, n))).find(isRunnable);
}

/** The outermost folders with a project.jsonc in `base`, itself included; what is nested in a project belongs to it. */
export function findRoots(base: string, depth = 5): string[] {
  if (isFile(join(base, MANIFEST))) return [base];
  if (depth === 0) return [];
  let entries;
  try {
    entries = readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIPPED.has(e.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => findRoots(join(base, e.name), depth - 1));
}

/** Whether `jpm import` has something to read in `dir`. */
export function isImportable(dir: string): boolean {
  return !isFile(join(dir, MANIFEST)) && BUILD_FILES.some((f) => isFile(join(dir, f)));
}
