# 0001. The Java extension learns the classpath from Eclipse's files

Status: accepted

## Decision

Each module gets a `.project`, `.classpath` and `.settings/` made from jpm's `project/load`, and a `.factorypath` when it has annotation processors.

- `java.project.referencedLibraries` knows one classpath for a whole folder: no modules, no test-only libraries. An importer of our own inside the Java extension's server would keep the files out of the project, but it is a Java plugin built against internals that change with its releases.
- The Java extension rewrites these files in its own style. What was written last is kept in `.cache/eclipse/written.json`, and only a difference to that is a change. Whose files they are is told by the `<comment>` in `.project`, which survives.
- Eclipse differs from javac in two ways, which the files make up for: automatic modules may read the class path only when `add-reads` says so, and warnings about `requires transitive` and automatic names follow the project's `-Xlint` instead of being on. The names of the automatic modules come from jpm (protocol 1.9).
- The question whether to change the JDK settings stays open until it is answered, so nothing waits for it.
- They are listed in the clone's `.git/info/exclude`: absolute paths of one machine do not belong in a commit, and a tracked `.gitignore` is not ours to edit.
- Classes go to `.cache/eclipse`, never to jpm's own output, so that the two builds do not trip over each other.
- The classes of Kotlin, Groovy and Scala are libraries: the folders jpm compiles them into. `jpm lsp` compiles them again when one of their files is saved and says so, since it already runs for the project. The Java extension then has to read the folder again and look at the open files again, which it does neither by itself.
- Such a folder is no part of a named module for Eclipse, so Java code in one does not see it. Eclipse can only patch a module with sources.
- The JDK is named by its release (`JavaSE-21`), because Eclipse has no portable way to name a folder. When the Java extension would use another release than jpm, the user is asked before their settings change.
