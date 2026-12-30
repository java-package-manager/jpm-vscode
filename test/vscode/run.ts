import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from "@vscode/test-electron";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Opens the fixture in a real VS Code with the Java extensions, and runs suite.ts inside it. */
const root = resolve(import.meta.dirname, "../..");
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "jpm-vscode-")));
const project = join(temp, "shop");
cpSync(join(root, "test/fixture"), project, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: project });
writeFileSync(join(project, ".gitignore"), ".cache/\ndist/\n");

const code = process.env.VSCODE_EXE ?? (await downloadAndUnzipVSCode());
let extensions = process.env.VSCODE_EXTENSIONS;
if (!extensions) {
  extensions = join(root, ".vscode-test/extensions");
  mkdirSync(extensions, { recursive: true });
  const [cli, ...args] = resolveCliArgsFromVSCodeExecutablePath(code, { reuseMachineInstall: true }) as [string, ...string[]];
  const wanted = ["redhat.java", "vscjava.vscode-java-debug", "vscjava.vscode-java-test"].flatMap((id) => ["--install-extension", id]);
  execFileSync(cli, [...args, `--extensions-dir=${extensions}`, ...wanted], { stdio: "inherit", shell: process.platform === "win32" });
}
const settings = join(temp, "user/User");
mkdirSync(settings, { recursive: true });
writeFileSync(
  join(settings, "settings.json"),
  JSON.stringify({
    "security.workspace.trust.enabled": false,
    "telemetry.telemetryLevel": "off",
    "redhat.telemetry.enabled": false,
    "java.server.launchMode": "Standard",
    "java.debug.settings.hotCodeReplace": "never",
    "extensions.autoUpdate": false,
    "update.mode": "none",
    "chat.disableAIFeatures": true,
    ...JSON.parse(process.env.VSCODE_SETTINGS ?? "{}"),
  }),
);
const { status } = spawnSync(
  code,
  [
    project,
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${join(root, "dist-test/suite.js")}`,
    `--extensions-dir=${extensions}`,
    `--user-data-dir=${join(temp, "user")}`,
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--skip-welcome",
    "--skip-release-notes",
    ...process.argv.slice(2),
  ],
  { stdio: "inherit", env: { ...process.env, JPM_NO_UPDATE_CHECK: "1" } },
);
if (status !== 0) {
  const logs = join(temp, "user/logs");
  for (const name of readdirSync(logs, { recursive: true, encoding: "utf8" }).filter((f) => /java-package-manager\.jpm.*\.log$/.test(f)))
    console.log(`--- ${name}\n${readFileSync(join(logs, name), "utf8")}`);
}
{
  const user = join(temp, "user");
  for (const name of readdirSync(user, { recursive: true, encoding: "utf8" }).filter((f) => /\.metadata[\\/]\.log$/.test(f)))
    console.log(`--- ${name}\n${readFileSync(join(user, name), "utf8").split("\n").filter((l) => /^!MESSAGE|^java|^Caused/.test(l) && !/(Installed|Started) reference/.test(l)).join("\n")}`);
  console.log(`--- classpath\n${readFileSync(join(project, "kotlin/.classpath"), "utf8")}`);
}
if (process.env.KEEP) console.log(temp);
else {
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (e) {
    console.log(`${temp} stays: ${e}`);
  }
}
process.exit(status ?? 1);
