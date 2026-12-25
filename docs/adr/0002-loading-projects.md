# 0002. Loading jpm projects

Status: accepted

## Decision

- One `jpm api` runs for each load, so a jpm upgraded in between is picked up. Completion keeps one for a minute after the last question.
- Loading may write `project.lock`. The contents of the manifests and the lock are hashed after each load, and a file event with the same hash is not a change.
- When a load fails, the last good one stays: a half-typed manifest does not take the classpath away.
- Only the outermost `project.jsonc` of a folder is a project. Fixtures and examples inside it are not loaded; jpm does not see them as part of it either.
- Untrusted and virtual workspaces are not supported: jpm runs what a project declares, and needs its files on disk.
