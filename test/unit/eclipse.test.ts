import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, optionValues, uniqueNames } from "../../src/eclipse.ts";
import type { Module, Package } from "../../src/model.ts";

const dir = process.platform === "win32" ? "C:\\work\\app" : "/work/app";
const at = (...path: string[]) => [dir, ...path].join(process.platform === "win32" ? "\\" : "/");

function module(more: Partial<Module> = {}): Module {
  return {
    name: "app", version: "1", dir, relativeDir: "app", main: {}, scripts: [], dependencies: [], packages: [], jdk: { release: 21 },
    folders: { sources: [at("src")], resources: [at("src", "assets")], tests: [at("test")], testResources: [], generatedSources: [], exclude: [] },
    ...more,
  };
}

const library = (more: Partial<Package> = {}): Package => ({ id: "g:a", kind: "maven", jars: ["/r/a.jar"], dependencies: [], scope: "compile", ...more });
const classpath = (m: Module, names = new Map<string, string>()) => describe(m, undefined, names).get(".classpath")!;

test("a resource folder inside the sources is left out of them", () => {
  const text = classpath(module());
  assert.match(text, /path="src" excluding="assets\/"/);
  assert.match(text, /path="src\/assets" excluding="\*\*\/\*\.java"/);
});

test("tests and their libraries stay out of the main classpath", () => {
  const text = classpath(module({ packages: [library({ scope: "test", sources: "/r/a-sources.jar" })] }));
  assert.match(text, /path="test" output="\.cache\/eclipse\/test-classes".*name="test" value="true"/);
  assert.match(text, /kind="lib" path="\/r\/a\.jar" sourcepath="\/r\/a-sources\.jar"><attributes><attribute name="test" value="true"\/>/);
});

test("a workspace module is a project, under its unique name", () => {
  const text = classpath(module({ packages: [library({ module: "core", jars: [] })] }), new Map([["core", "shop.core"]]));
  assert.match(text, /kind="src" path="\/shop\.core" combineaccessrules="false".*without_test_code/);
});

test("folders outside the module are linked, and the module's own folder can be the source folder", () => {
  const files = describe(module({ folders: { ...module().folders, sources: [dir, at("..", "shared")] } }), undefined, new Map());
  assert.match(files.get(".classpath")!, /path="" excluding="\.cache\/\|dist\/\|/);
  assert.match(files.get(".classpath")!, /path="linked\/0"/);
  assert.match(files.get(".project")!, /<name>linked\/0<\/name>/);
});

test("the module path and javac's module options reach Java", () => {
  const text = classpath(
    module({
      packages: [library(), library({ jars: ["/r/b.jar"] })],
      modulePath: { name: "m", modulePath: ["/r/a.jar"], classPath: ["/r/b.jar"], options: ["--add-reads", "m=ALL-UNNAMED"], automatic: ["auto"] },
      javacArgs: ["--add-exports=java.base/sun.x=m", "--add-exports", "java.base/sun.y=m"],
    }),
  );
  assert.match(text, /JavaSE-21"><attributes><attribute name="module" value="true"\/><attribute name="add-exports" value="java\.base\/sun\.x=m:java\.base\/sun\.y=m"\/><attribute name="add-reads" value="m=ALL-UNNAMED:auto=ALL-UNNAMED"\/>/);
  assert.match(text, /a\.jar"><attributes><attribute name="module"/);
  assert.match(text, /b\.jar"\/>/);
});

test("compiler settings follow the release and javac's options", () => {
  const prefs = (m: Module) => describe(m, undefined, new Map()).get(".settings/org.eclipse.jdt.core.prefs")!;
  assert.match(prefs(module()), /compiler\.release=enabled/);
  assert.match(prefs(module({ jdk: { release: 8 } })), /compiler\.source=1\.8/);
  assert.match(classpath(module({ jdk: { release: 8 } })), /JavaSE-1\.8/);
  assert.match(prefs(module({ javacArgs: ["--enable-preview", "-parameters"] })), /methodParameters=generate[^]*enablePreviewFeatures=enabled/);
  assert.match(prefs(module({ javacArgs: ["--add-exports=a/b=c"] })), /compiler\.release=disabled/);
  assert.match(prefs(module()), /APILeak=ignore/);
  assert.match(prefs(module({ javacArgs: ["-Xlint:all,-exports"] })), /APILeak=ignore[^]*unstableAutoModuleName=warning/);
});

test("annotation processors are described only when there are some", () => {
  assert.equal(describe(module(), { processor: [] }, new Map()).has(".factorypath"), false);
  const files = describe(module({ javacArgs: ["-Akey=value"] }), { processor: [library()] }, new Map());
  assert.match(files.get(".factorypath")!, /EXTJAR" id="\/r\/a\.jar"/);
  assert.match(files.get(".settings/org.eclipse.jdt.apt.core.prefs")!, /processorOptions\/key=value/);
});

test("paths and names are escaped", () => {
  const files = describe(module({ packages: [library({ jars: ['/r/a&"b.jar'] })] }), undefined, new Map([["app", "a<b"]]));
  assert.match(files.get(".classpath")!, /a&amp;&quot;b\.jar/);
  assert.match(files.get(".project")!, /<name>a&lt;b<\/name>/);
});

test("names two projects share become unique, whatever their case", () => {
  const names = uniqueNames([
    { root: "/a", name: "one", modules: ["core", "app"] },
    { root: "/b", name: "two", modules: ["Core"] },
  ]);
  assert.deepEqual([...names.get("/a")!.values()], ["core", "app"]);
  assert.deepEqual([...names.get("/b")!.values()], ["two.Core"]);
});

test("optionValues reads both spellings", () => {
  assert.deepEqual(optionValues(["--add-reads", "a=b", "--add-reads=c=d", "--add-reads"], "add-reads"), ["a=b", "c=d"]);
});

test("the classes of Kotlin, Groovy and Scala are libraries that other modules see", () => {
  const folders = { ...module().folders, otherClasses: [at(".cache", "build", "app", "kotlin-classes")], otherTestClasses: ["/w/test-kotlin-classes"] };
  const text = classpath(module({ folders }));
  assert.match(text, /kind="lib" exported="true" path="\.cache\/build\/app\/kotlin-classes"><attributes><attribute name="optional" value="true"\/><\/attributes>/);
  assert.match(text, /path="\/w\/test-kotlin-classes"><attributes><attribute name="optional" value="true"\/><attribute name="test" value="true"\/>/);
});

test("the drive of a folder of classes is a capital letter, as Eclipse calls it", () => {
  const folders = { ...module().folders, otherClasses: ["c:\\elsewhere\\kotlin-classes"] };
  const files = describe(module({ folders }), undefined, new Map());
  assert.match(files.get(".classpath")!, /path="C:\\elsewhere\\kotlin-classes"/);
});
