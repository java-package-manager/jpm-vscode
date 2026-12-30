# 0005. Debugging `jpm dev`

Status: accepted

## Decision

- jpm runs as a task, with the debug agent in `JPM_JVM_ARGS`, so the program's output and input are in a terminal as without a debugger, and jpm needs no debugging of its own.
- The JVM connects to the extension (`server=n`), not the other way round. `jpm dev` starts a new JVM after each change, and this way nobody has to guess when one is ready.
- The Java debugger can only connect, not listen. A relay inside the extension joins the two connections.
- `jpm dev --restart` is used: when classes are reloaded in place, the JVM removes the breakpoints in them.
- Each JVM gets a debug session of its own. When the debugger is told to leave a program that still runs, the user stopped it, and `jpm dev` ends too. The Restart button starts `jpm dev` again.
