# 0006. Folders that several modules share

Status: accepted

## Context

Since jpm 0.48.0 several modules can list the same folder in `"sources"` or `"resources"`, and when two folders a module lists have the same file, only the one in the earlier folder is used (jpm's ADR 0038). Eclipse takes every file of every folder. It reports "The type … is already defined" for a class that is there twice. Of a resource that is there twice it first copies the earlier one, and then the other as soon as that is saved.

## Decision

- **The files that are replaced are exclusions in the `.classpath`**, as in the files `jpm lsp` writes. jpm's model names the folders only, so the extension reads them and applies jpm's rule: files of any kind, by their path below the folder, without those in a resource folder inside the sources. Generated sources and tests have no part in it.
- **Replaced resources are excluded too.** `jpm lsp` does not do that yet.
- **Only for a project that jpm 0.48.0 or newer loaded.** For an older jpm the same class in two folders is an error, which Java should show as well. Its files, and those of modules in which nothing is replaced, stay as they were.
- **A folder outside the module that is used in part gets a longer link**, such as `linked/partly-0/shared/src` instead of `linked/0`. A file that is open belongs to one of the projects that have it, and the Java extension takes the one where its path is the shortest, even when that project leaves the file out. It then finds no problems but those of syntax. The path below the common folder is longer than the one in the project the folder belongs to, so a project that uses the whole folder is asked first.
- **Each folder is read once for all modules**, each time the files are written. Nothing is read for a module with one folder.
- **A file or folder that comes or goes in a folder that can replace something** has the modules that list it described again, 0.4 seconds after the last such event. Only those whose files say something else then are loaded again by the Java extension. Changes inside files do not matter, so they are not watched.

## Consequences

- An open shared file shows the problems of one module only.
- When every module that lists a folder leaves something out of it, the Java extension can still ask a project that leaves the open file out.
- Eclipse creates empty folders for the parents of links, `linked/` in the module as before, and now also below it.
- VS Code reports changes in the folders that are open. When only a module is open, files that come or go in shared folders elsewhere are noticed when the project is loaded again.
