import { isAbsolute, relative, sep } from "node:path";
import { isBelow, type Listing, replaced } from "./folders.ts";
import type { Classpaths, Module, Package } from "./model.ts";

/** The comment of every project jpm writes, here or in `jpm lsp`, which Eclipse keeps: one without it is somebody else's. */
export const MARKER = "Written by jpm";
export const OUTPUT = ".cache/eclipse";

/** What each file is, relative to the module's folder. */
export type Files = Map<string, string>;

const NAMED_OPTIONS = ["add-exports", "add-opens", "add-reads"];

/**
 * Eclipse's description of a module, which the Java extension reads. `names` maps jpm's module names to unique ones.
 * With `list`, files that an earlier folder replaces are left out.
 */
export function describe(module: Module, classpaths: Classpaths | undefined, names: Map<string, string>, list?: Listing): Files {
  const processors = [...new Set((classpaths?.processor ?? []).flatMap((p) => p.jars))];
  const files: Files = new Map();
  const { entries, links } = classpath(module, names, list);
  files.set(".project", project(names.get(module.name) ?? module.name, links));
  files.set(".classpath", xml(`<classpath>\n${entries.map((e) => `\t${e}\n`).join("")}</classpath>\n`));
  files.set(".settings/org.eclipse.jdt.core.prefs", prefs(compilerPreferences(module, processors.length > 0)));
  files.set(".settings/org.eclipse.core.resources.prefs", prefs({ "encoding/<project>": "UTF-8" }));
  if (processors.length > 0) {
    files.set(".settings/org.eclipse.jdt.apt.core.prefs", prefs(processorPreferences(module)));
    files.set(
      ".factorypath",
      xml(`<factorypath>\n${processors.map((j) => `\t<factorypathentry kind="EXTJAR" id="${escape(j)}" enabled="true" runInBatchMode="false"/>\n`).join("")}</factorypath>\n`),
    );
  }
  return files;
}

/** Eclipse needs one name for each project of a window; a name two jpm projects share gets the project's name before it. */
export function uniqueNames(projects: { root: string; name: string; modules: string[] }[]): Map<string, Map<string, string>> {
  const taken = new Set<string>();
  const out = new Map<string, Map<string, string>>();
  for (const p of projects) {
    const names = new Map<string, string>();
    for (const m of p.modules) {
      let name = m;
      for (let i = 1; taken.has(name.toLowerCase()); i++) name = i === 1 ? `${p.name}.${m}` : `${p.name}.${m}-${i}`;
      taken.add(name.toLowerCase());
      names.set(m, name);
    }
    out.set(p.root, names);
  }
  return out;
}

function classpath(module: Module, names: Map<string, string>, list?: Listing): { entries: string[]; links: Map<string, string> } {
  const f = module.folders;
  const links = new Map<string, string>();
  const place = (folder: string, partly: boolean): string => {
    if (folder === module.dir) return "";
    const inside = within(module.dir, folder);
    if (inside !== undefined) return inside;
    const name = partly ? `linked/partly-${links.size}/${belowCommon(module.dir, folder)}` : `linked/${links.size}`;
    links.set(name, folder);
    return name;
  };
  const kinds: [string[], boolean, "java" | "resource" | "generated"][] = [
    [f.sources, false, "java"],
    [f.generatedSources, false, "generated"],
    [f.resources, false, "resource"],
    [f.tests, true, "java"],
    [f.testResources, true, "resource"],
  ];
  const unused = list ? [...replaced(f.sources, f.resources, list), ...replaced(f.resources, [], list).filter((file) => !file.endsWith(".java"))] : [];
  const all = kinds.flatMap(([folders]) => folders);
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const [folders, test, kind] of kinds) {
    for (const folder of folders) {
      if (seen.has(folder)) continue;
      seen.add(folder);
      const nested = all.flatMap((other) => within(folder, other) || []).map((path) => `${path}/`);
      const excluded = [...new Set([...(kind === "resource" ? ["**/*.java"] : []), ...(folder === module.dir ? [".cache/", "dist/"] : []), ...nested])];
      const files = unused.filter((file) => isBelow(folder, file)).map((file) => within(folder, file)!);
      const left = files.filter((file) => !excluded.some((path) => path.endsWith("/") && file.startsWith(path))).map(pattern);
      excluded.push(...left);
      const attributes: Record<string, string> = { optional: "true" };
      if (test) attributes.test = "true";
      if (kind === "generated") attributes.ignore_optional_problems = "true";
      entries.push(
        entry({ kind: "src", path: place(folder, left.length > 0), excluding: excluded.join("|"), output: `${OUTPUT}/${test ? "test-classes" : "classes"}` }, attributes),
      );
    }
  }
  const named = module.modulePath;
  const modular = new Set(named?.modulePath);
  const jre: Record<string, string> = named ? { module: "true" } : {};
  for (const option of NAMED_OPTIONS) {
    const values = optionValues(javacArgs(module), option);
    if (option === "add-reads" && named && named.classPath.length > 0) values.push(...(named.automatic ?? []).map((name) => `${name}=ALL-UNNAMED`));
    if (values.length > 0) jre[option] = values.join(":");
  }
  entries.push(
    entry(
      {
        kind: "con",
        path: `org.eclipse.jdt.launching.JRE_CONTAINER/org.eclipse.jdt.internal.debug.ui.launcher.StandardVMType/${environment(module.jdk.release)}`,
      },
      jre,
    ),
  );
  for (const p of module.packages) entries.push(...packageEntries(p, named !== undefined, modular, names));
  for (const [folders, attributes] of [[f.otherClasses, {}], [f.otherTestClasses, { test: "true" }]] as const) {
    for (const folder of folders ?? []) entries.push(entry({ kind: "lib", exported: "true", path: within(module.dir, folder) ?? upperDrive(folder) }, { optional: "true", ...attributes }));
  }
  entries.push(entry({ kind: "output", path: `${OUTPUT}/classes` }, {}));
  return { entries, links };
}

function packageEntries(p: Package, named: boolean, modular: Set<string>, names: Map<string, string>): string[] {
  const attributes: Record<string, string> = p.scope === "test" ? { test: "true" } : {};
  if (p.module !== undefined) {
    if (p.scope !== "test") attributes.without_test_code = "true";
    if (named) attributes.module = "true";
    return [entry({ kind: "src", path: `/${names.get(p.module) ?? p.module}`, combineaccessrules: "false" }, attributes)];
  }
  return p.jars.map((jar) =>
    entry({ kind: "lib", path: jar, sourcepath: p.sources }, modular.has(jar) ? { ...attributes, module: "true" } : attributes),
  );
}

function compilerPreferences(module: Module, processors: boolean): Record<string, string> {
  const level = module.jdk.release < 9 ? `1.${module.jdk.release}` : String(module.jdk.release);
  const args = javacArgs(module);
  const core = "org.eclipse.jdt.core.compiler";
  return {
    [`${core}.codegen.targetPlatform`]: level,
    [`${core}.compliance`]: level,
    [`${core}.source`]: level,
    [`${core}.release`]: optionValues(args, "add-exports").length > 0 ? "disabled" : "enabled",
    [`${core}.problem.enablePreviewFeatures`]: args.includes("--enable-preview") ? "enabled" : "disabled",
    [`${core}.problem.reportPreviewFeatures`]: "ignore",
    [`${core}.codegen.methodParameters`]: args.includes("-parameters") ? "generate" : "do not generate",
    [`${core}.problem.APILeak`]: linted(args, "exports") ? "warning" : "ignore",
    [`${core}.problem.unstableAutoModuleName`]: linted(args, "requires-automatic") ? "warning" : "ignore",
    [`${core}.processAnnotations`]: processors ? "enabled" : "disabled",
  };
}

function processorPreferences(module: Module): Record<string, string> {
  const out: Record<string, string> = {
    "org.eclipse.jdt.apt.aptEnabled": "true",
    "org.eclipse.jdt.apt.reconcileEnabled": "true",
    "org.eclipse.jdt.apt.genSrcDir": `${OUTPUT}/generated`,
    "org.eclipse.jdt.apt.genTestSrcDir": `${OUTPUT}/generated-tests`,
  };
  for (const arg of javacArgs(module)) {
    const [, key, value] = /^-A([^=]+)(?:=(.*))?$/.exec(arg) ?? [];
    if (key) out[`org.eclipse.jdt.apt.processorOptions/${key}`] = value ?? "";
  }
  return out;
}

function javacArgs(module: Module): string[] {
  return [...(module.javacArgs ?? []), ...(module.modulePath?.options ?? [])];
}

/** Whether javac warns about `category`, which it does not do by itself. */
function linted(args: string[], category: string): boolean {
  const enabled = args.flatMap((a) => (a === "-Xlint" ? ["all"] : a.startsWith("-Xlint:") ? a.slice(7).split(",") : []));
  return enabled.includes(category) || (enabled.includes("all") && !enabled.includes(`-${category}`));
}

/** The values of `--name value` and `--name=value`. */
export function optionValues(args: string[], name: string): string[] {
  const out = args.flatMap((arg, i) => {
    if (arg === `--${name}`) return args[i + 1] ?? [];
    return arg.startsWith(`--${name}=`) ? arg.slice(name.length + 3) : [];
  });
  return [...new Set(out)];
}

export function environment(release: number): string {
  return release < 9 ? `JavaSE-1.${release}` : `JavaSE-${release}`;
}

/** `path` relative to `base` with slashes, or undefined when it is not strictly inside. */
function within(base: string, path: string): string | undefined {
  const out = relative(base, path);
  return out === "" || out === ".." || out.startsWith(`..${sep}`) || isAbsolute(out) ? undefined : out.split(sep).join("/");
}

/**
 * `folder` without what it shares with `module`, as the name of a link to a folder that the module uses in part. Of the
 * projects that have a file, the Java extension asks the one where its path is the shortest: that must not be one that
 * leaves the file out.
 */
function belowCommon(module: string, folder: string): string {
  return relative(module, folder)
    .split(sep)
    .filter((part) => part !== "..")
    .join("/");
}

/** Eclipse separates patterns with `|`, and has no way to write that or a `*` in one. */
function pattern(path: string): string {
  return path.replace(/[|*]/g, "?");
}

function project(name: string, links: Map<string, string>): string {
  const linked = [...links].map(
    ([link, folder]) => `\t\t<link>\n\t\t\t<name>${escape(link)}</name>\n\t\t\t<type>2</type>\n\t\t\t<location>${escape(folder.split(sep).join("/"))}</location>\n\t\t</link>\n`,
  );
  return xml(
    `<projectDescription>
	<name>${escape(name)}</name>
	<comment>${MARKER}</comment>
	<projects>
	</projects>
	<buildSpec>
		<buildCommand>
			<name>org.eclipse.jdt.core.javabuilder</name>
			<arguments>
			</arguments>
		</buildCommand>
	</buildSpec>
	<natures>
		<nature>org.eclipse.jdt.core.javanature</nature>
	</natures>
${linked.length > 0 ? `\t<linkedResources>\n${linked.join("")}\t</linkedResources>\n` : ""}</projectDescription>
`,
  );
}

function entry(attributes: Record<string, string | undefined>, extra: Record<string, string>): string {
  const own = Object.entries(attributes)
    .filter(([k, v]) => v !== undefined && (v !== "" || k === "path"))
    .map(([k, v]) => ` ${k}="${escape(v as string)}"`)
    .join("");
  const more = Object.entries(extra).map(([k, v]) => `<attribute name="${k}" value="${escape(v)}"/>`);
  return more.length === 0 ? `<classpathentry${own}/>` : `<classpathentry${own}><attributes>${more.join("")}</attributes></classpathentry>`;
}

function xml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

function prefs(values: Record<string, string>): string {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v.replaceAll("\\", "\\\\")}`);
  return ["eclipse.preferences.version=1", ...lines.sort(), ""].join("\n");
}

function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Eclipse calls drives by capital letters, and does not see changes in a folder of classes that is given with a small one, as VS Code does. */
function upperDrive(path: string): string {
  return path.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}
