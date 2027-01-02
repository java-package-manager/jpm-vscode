# Changelog

## Unreleased

- Folders that several modules share, which needs jpm 0.48.0: when two folders of a module have the same source file or resource, Java uses the one in the earlier folder, as jpm does, instead of reporting the class as defined twice. Files that you add, delete or rename are noticed.

## 0.2.0

- Java sees the classes of a module's Kotlin, Groovy and Scala sources, compiled again when you save one of them. This needs jpm 0.42.0.
- **jpm: Debug with jpm dev**, and a button for it in the jpm view, attach the debugger to `jpm dev` and attach it again when a change starts the program again.
- Completion, documentation and problems in the settings files of extensions, such as `jpm-format.jsonc`, without a `"$schema"` line.

## 0.1.0

The first version: Java support from jpm's classpaths, `project.jsonc` problems and completion, the jpm view, tasks and commands.
