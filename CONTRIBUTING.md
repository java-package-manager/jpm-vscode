# Contributing to jpm-vscode

jpm-vscode is the VS Code extension for jpm. [AGENTS.md](AGENTS.md) has the commands and where things live; what comes next is in [ROADMAP.md](ROADMAP.md), and jpm's own plan in its [ROADMAP.md](https://github.com/java-package-manager/jpm/blob/main/ROADMAP.md).

It needs Node.js 22.18 or newer and jpm on `PATH`. After `npm ci`, press F5 in VS Code to start one with the extension.

## Rules for the code

- No `//` or `/* */` comments. Decisions go into [docs/adr](docs/adr); `/** */` is fine.
- The extension learns about a project only from jpm, over the [jpm protocol](https://github.com/java-package-manager/jpm/blob/main/docs/protocol.md). It never reads build files itself, and never bundles a jpm.
- No stability before 1.0.

## Releases

Change `version` in `package.json` and `CHANGELOG.md`, and push to `main`: CI tags the commit and releases it on GitHub. It also publishes to the VS Code Marketplace when the `VSCE_PAT` secret is set, and to Open VSX when `OVSX_PAT` is set.
