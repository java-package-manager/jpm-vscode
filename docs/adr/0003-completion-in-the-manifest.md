# 0003. Who completes what in project.jsonc

Status: accepted

## Decision

- With a `"$schema"` line, VS Code's own JSON support completes and explains the fields, so completion and hover of `jpm lsp` are left out. Without one, `jpm lsp` does it.
- Packages and versions come from the extension, over the jpm protocol, because `jpm lsp` completes only versions that are cached already.
- Problems always come from `jpm lsp`.
