# 0004. Schemas of extensions' settings files

Status: accepted

## Decision

- Which file belongs to which schema comes from jpm (`extensions/list`), for the project's folder and its modules' folders.
- The extension applies the schema itself, with the library VS Code's JSON support is made of. VS Code takes schemas for file names only from a `package.json`, which does not know a project's extensions, and from the user's settings, which are not ours to edit.
- A file with a `"$schema"` line is left to VS Code, so nothing is there twice.
- Only what the schema finds is reported. VS Code reports broken JSON in these files already.
