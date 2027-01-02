import { lstatSync, readdirSync, statSync, type Dirent } from "node:fs";
import { join, sep } from "node:path";

/** The files below a folder, as sorted paths relative to it with slashes. */
export type Listing = (folder: string) => string[];

const SKIPPED = new Set([".cache", ".git"]);

/** Reads each folder once, however many modules share it. Like jpm, it reads linked files and no linked folders. */
export function listing(): Listing {
  const known = new Map<string, string[]>();
  return (folder) => {
    let files = known.get(folder);
    if (!files) {
      files = lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ? read(folder, "") : [];
      known.set(folder, files.sort());
    }
    return files;
  };
}

/** The files that an earlier one of `folders` has too, which jpm leaves out. What is in `skipped` does not take part. */
export function replaced(folders: string[], skipped: string[], list: Listing): string[] {
  if (folders.length < 2) return [];
  const names = new Set<string>();
  const used = new Set<string>();
  const out = new Set<string>();
  for (const folder of folders) {
    for (const name of list(folder)) {
      const file = join(folder, name);
      if (skipped.some((s) => isBelow(s, file))) continue;
      if (!names.has(name)) used.add(file);
      else if (!used.has(file)) out.add(file);
      names.add(name);
    }
  }
  return [...out];
}

/** Whether `path` is somewhere in `folder`, when both are written the same way. */
export function isBelow(folder: string, path: string): boolean {
  return path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

function read(folder: string, prefix: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    if (e.isDirectory()) return SKIPPED.has(e.name) ? [] : read(join(folder, e.name), `${prefix}${e.name}/`);
    const file = e.isFile() || (e.isSymbolicLink() && statSync(join(folder, e.name), { throwIfNoEntry: false })?.isFile());
    return file ? [prefix + e.name] : [];
  });
}
