# jpm for VS Code

Support for [jpm](https://github.com/java-package-manager/jpm) projects in VS Code. The Java extension gets each module's sources, dependencies, JDK and compiler options from jpm, so completion, navigation, running, debugging and tests work as jpm builds the code.

Requires VS Code 1.100 or newer and jpm 0.24.0 or newer; problems as you type need jpm 0.35.0, Java modules that use libraries without a `module-info` need 0.38.0, the classes of Kotlin, Groovy and Scala need 0.42.0, and folders that several modules share need 0.48.0. If jpm is missing, the jpm view offers to install it.

## Install

Install **jpm for Java** from the Extensions view, or run:

```sh
code --install-extension java-package-manager.jpm
```

Each release is also a `.vsix` file on [GitHub](https://github.com/java-package-manager/jpm-vscode/releases), for **Extensions | ⋯ | Install from VSIX…**.

It brings along [Language Support for Java](https://marketplace.visualstudio.com/items?itemName=redhat.java), [Debugger for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-java-debug) and [Test Runner for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-java-test). You can disable any of them.

## What it does

- **Java**: workspaces, test-only dependencies, sources of libraries, Java modules and annotation processors. When `project.jsonc` or `project.lock` changes, the project is loaded again. The classes of a module's Kotlin, Groovy and Scala sources are compiled again when you save one of them.
- **Folders that several modules share**: when two of a module's `"sources"` or `"resources"` folders have the same file, Java uses the one in the earlier folder, as jpm does, also when you add, delete or rename a file.
- **`project.jsonc`**: problems as you type, and completion of fields, packages from Maven Central and their versions.
- **jpm view**: each project's tasks, modules and dependency tree, with buttons to add and remove dependencies and to ask why a package is there.
- **Tasks**: `jpm build`, `test`, `check`, scripts and the commands of extensions are in **Terminal | Run Task**. Compiler errors go to the Problems view.
- **Extensions with a language server**, such as [jpm-format](https://github.com/java-package-manager/jpm-format), show their problems and fixes in the editor and format documents. To format when you save, turn on VS Code's `editor.formatOnSave`; if VS Code asks which formatter to use for Java, choose **jpm**.
- **Debugging with `jpm dev`**: the button next to `dev` in the jpm view, or **jpm: Debug with jpm dev**. When you save a change, jpm starts the program again and the debugger attaches again. Stopping the debugger ends `jpm dev`.
- **Settings of extensions**, such as `jpm-format.jsonc`: completion, documentation and problems, without a `"$schema"` line.
- **Commands**: **jpm: New Project…**, **Import Maven or Gradle Build**, **Add Dependency…**, **Install** and **Update Dependencies**.

A command of your own in `.vscode/tasks.json`:

```jsonc
{
  "version": "2.0.0",
  "tasks": [{ "type": "jpm", "args": ["build", "--release"], "problemMatcher": ["$jpm-javac", "$jpm-manifest"] }]
}
```

## Files it writes

The Java extension reads Eclipse's project files, so jpm for VS Code writes `.project`, `.classpath` and `.settings/` into each module (and `.factorypath` with annotation processors), with their output in `.cache/eclipse/`. In a git repository they are listed in `.git/info/exclude`, so they do not show up as changes. A module with a `.project` or `.classpath` from somewhere else is left alone. Set `jpm.java.enabled` to `false` to write none.

## Settings

| Setting | |
|---|---|
| `jpm.path` | The jpm executable, when it is not in `~/.jpm/bin` or on `PATH` |
| `jpm.java.enabled` | Describe jpm projects to the Java extension |
| `jpm.languageServer.enabled` | Run jpm's language server |

## Limits

- Java code in a module with a `module-info.java` does not see the classes of the module's own Kotlin, Groovy and Scala sources in the editor.
- A file in a folder that several modules share is shown with the problems of one of these modules. `jpm build` checks all of them.
- Resources are copied as they are when you run from the editor; `"filter"` is applied by jpm only.
- A project inside another project's folder that is not one of its modules is not loaded. Open its folder to work on it.

The extension collects no usage data.
