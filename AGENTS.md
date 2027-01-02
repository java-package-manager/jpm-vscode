# AGENTS.md

Facts for AI agents working on jpm-vscode. Reasons are in [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/adr](docs/adr).

## Commands

| What | Command |
|---|---|
| Types | `npm run lint` |
| Unit tests | `npm test` |
| Tests in a real VS Code with the Java extensions | `npm run test:vscode` (needs jpm on `PATH`; `xvfb-run -a` without a display) |
| Extension file | `npm run package` |

## Where things live

- `src/projects.ts` finds projects and loads them through `src/rpc.ts` (`jpm api`); everything else listens to it.
- `src/folders.ts` finds the files that an earlier source folder replaces.
- `src/eclipse.ts` turns a module into Eclipse's files, `src/java.ts` writes them and tells the Java extension.
- `src/server.ts` runs `jpm lsp`; `src/completion.ts` completes packages and versions; `src/view.ts` is the jpm view.
- `src/settings.ts` gives the settings files of extensions their schemas.
- `src/dev.ts` debugs `jpm dev`: `src/relay.ts` joins each JVM it starts with a debugger.
- `src/tasklist.ts` decides which tasks there are, `src/tasks.ts` makes them VS Code's; `src/commands.ts` has the commands.
- `eclipse.ts`, `find.ts`, `folders.ts`, `manifest.ts`, `model.ts`, `relay.ts`, `rpc.ts` and `tasklist.ts` do not import `vscode`: `test/unit` tests them.
- `test/vscode/suite.ts` runs inside VS Code on `test/fixture`.
- `ROADMAP.md`: what is not done yet; remove an item once it is done.

## Rules that must not be broken

- No `//` or `/* */` comments (decisions go into `docs/adr`); `/** */` on what needs it.
- Learn about projects only through jpm; never bundle jpm.
- Do not push, tag, or file issues without being asked.

## Done means

`npm run lint`, `npm test` and `npm run test:vscode` pass, `README.md` describes user-facing changes, `CHANGELOG.md` names them, and the commit message says what changed and why.
