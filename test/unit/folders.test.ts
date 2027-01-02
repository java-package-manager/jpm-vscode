import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { describe } from "../../src/eclipse.ts";
import { type Listing, listing, replaced } from "../../src/folders.ts";
import { isSince, type Module } from "../../src/model.ts";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "jpm-folders-")));
after(() => rmSync(root, { recursive: true, force: true }));

let next = 0;

/** A workspace of its own with these empty files. */
function workspace(...files: string[]): (...path: string[]) => string {
  const dir = join(root, String(next++));
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "");
  }
  return (...path) => join(dir, ...path);
}

function module(dir: string, folders: Partial<Module["folders"]>): Module {
  return {
    name: "app", version: "1", dir, relativeDir: "app", main: {}, scripts: [], dependencies: [], packages: [], jdk: { release: 21 },
    folders: { sources: [], resources: [], tests: [], testResources: [], generatedSources: [], exclude: [], ...folders },
  };
}

/** The exclusions of each folder in the `.classpath`, by its path there. */
function excluded(m: Module, list: Listing | undefined = listing()): Record<string, string[]> {
  const text = describe(m, undefined, new Map(), list).get(".classpath")!;
  const entries = [...text.matchAll(/kind="src" path="([^"]*)"(?: excluding="([^"]*)")?/g)];
  return Object.fromEntries(entries.map(([, path, patterns]) => [path, patterns?.split("|") ?? []]));
}

test("a source file that an earlier folder has too is left out of the later ones", () => {
  const at = workspace("app/src/a/One.java", "old/src/a/One.java", "old/src/a/Two.java", "shared/a/One.java", "shared/a/Two.java", "shared/a/Three.java", "shared/a/Code.kt", "old/src/a/Code.kt");
  assert.deepEqual(excluded(module(at("app"), { sources: [at("app", "src"), at("old", "src"), at("shared")] })), {
    src: [],
    "linked/partly-0/old/src": ["a/One.java"],
    "linked/partly-1/shared": ["a/Code.kt", "a/One.java", "a/Two.java"],
  });
});

test("the order of the folders decides, and each module has its own", () => {
  const at = workspace("app/src/A.java", "shared/A.java");
  const list = listing();
  assert.deepEqual(excluded(module(at("app"), { sources: [at("shared"), at("app", "src")] }), list), { "linked/0": [], src: ["A.java"] });
  assert.deepEqual(excluded(module(at("app"), { sources: [at("app", "src"), at("shared")] }), list), { src: [], "linked/partly-0/shared": ["A.java"] });
});

test("resources follow the same rule, apart from Java files, which are left out anyway", () => {
  const at = workspace("app/res/a.txt", "app/res/A.java", "shared/a.txt", "shared/A.java", "shared/b.txt");
  assert.deepEqual(excluded(module(at("app"), { resources: [at("app", "res"), at("shared")] })), {
    res: ["**/*.java"],
    "linked/partly-0/shared": ["**/*.java", "a.txt"],
  });
});

test("resources inside the sources, generated sources and tests replace nothing", () => {
  const at = workspace("app/src/assets/a.txt", "app/src/A.java", "app/gen/A.java", "app/test/A.java", "shared/assets/a.txt", "shared/B.java");
  const folders = { sources: [at("app", "src"), at("shared")], resources: [at("app", "src", "assets"), at("shared", "assets")], generatedSources: [at("app", "gen")], tests: [at("app", "test")] };
  assert.deepEqual(excluded(module(at("app"), folders)), {
    src: ["assets/"],
    "linked/0": ["assets/"],
    gen: [],
    "src/assets": ["**/*.java"],
    "linked/partly-1/shared/assets": ["**/*.java", "a.txt"],
    test: [],
  });
});

test("a file in a folder that is left out as a whole is not named again", () => {
  const at = workspace("app/src/gen/A.java", "shared/gen/A.java", "shared/gen/B.java");
  assert.deepEqual(excluded(module(at("app"), { sources: [at("app", "src"), at("shared"), at("shared", "gen")] })), {
    src: [],
    "linked/0": ["gen/"],
    "linked/partly-1/shared/gen": ["A.java"],
  });
});

test("nothing is read or left out with one folder, with other names, or for an older jpm", () => {
  const at = workspace("app/src/A.java", "shared/A.java", "other/B.java");
  const never = () => assert.fail("the folder was read");
  assert.deepEqual(excluded(module(at("app"), { sources: [at("shared")], resources: [at("other")] }), never), { "linked/0": [], "linked/1": ["**/*.java"] });
  assert.deepEqual(excluded(module(at("app"), { sources: [at("app", "src"), at("other"), at("missing")] })), { src: [], "linked/0": [], "linked/1": [] });
  const both = module(at("app"), { sources: [at("app", "src"), at("shared")] });
  const text = describe(both, undefined, new Map(), undefined).get(".classpath")!;
  assert.doesNotMatch(text, /excluding|partly/);
});

test("names are escaped for XML, and what Eclipse reads as a pattern becomes a wildcard", () => {
  const list: Listing = () => ["a&b/C.java", "a|b.txt"];
  const files = describe(module(join(root, "app"), { sources: [join(root, "app", "src"), join(root, "x&y")] }), undefined, new Map(), list);
  assert.match(files.get(".classpath")!, /path="linked\/partly-0\/x&amp;y" excluding="a&amp;b\/C\.java\|a\?b\.txt"/);
  assert.match(files.get(".project")!, /<name>linked\/partly-0\/x&amp;y<\/name>/);
});

test("a listing has slashes, reads a folder once, and reads no build output and no linked folder", { skip: process.platform === "win32" && "links need rights on Windows" }, () => {
  const at = workspace("src/a/b/C.java", "src/.cache/D.java", "src/.git/config", "elsewhere/E.java");
  symlinkSync(at("elsewhere"), at("src", "linked"));
  symlinkSync(at("elsewhere", "E.java"), at("src", "E.java"));
  symlinkSync(at("gone"), at("src", "Broken.java"));
  const list = listing();
  assert.deepEqual(list(at("src")), ["E.java", "a/b/C.java"]);
  assert.deepEqual(list(at("src", "linked")), []);
  writeFileSync(at("src", "New.java"), "");
  assert.equal(list(at("src")).length, 2);
  assert.equal(listing()(at("src")).length, 3);
});

test("replaced names each file once", () => {
  const at = workspace("a/X.java", "b/X.java");
  assert.deepEqual(replaced([at("a"), at("b"), at("b")], [], listing()), [at("b", "X.java")]);
});

test("versions compare by number", () => {
  assert.deepEqual(["0.48.0", "0.100.1", "1.0.0", "0.47.9", "0.9.0"].map((v) => isSince(v, [0, 48])), [true, true, true, false, false]);
});
