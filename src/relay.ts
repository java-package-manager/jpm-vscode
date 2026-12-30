import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

/**
 * Joins the JVMs of one program, which `jpm dev` starts one after the other, with the debuggers that attach to them. A
 * JVM connects by itself as soon as it can be debugged, so nobody has to guess when that is.
 */
export class Relay {
  readonly jvmPort: number;
  readonly debuggerPort: number;
  private readonly waiting: () => void;
  private readonly servers: Server[];
  private readonly sockets = new Set<Socket>();
  private readonly jvms: Socket[] = [];
  private readonly debuggers: Socket[] = [];

  private constructor(jvms: Server, debuggers: Server, waiting: () => void) {
    this.waiting = waiting;
    this.servers = [jvms, debuggers];
    this.jvmPort = (jvms.address() as AddressInfo).port;
    this.debuggerPort = (debuggers.address() as AddressInfo).port;
    jvms.on("connection", (s) => this.arrived(s, this.jvms, this.debuggers));
    debuggers.on("connection", (s) => this.arrived(s, this.debuggers, this.jvms));
  }

  /** `waiting` is called when a JVM waits for a debugger on `debuggerPort` and none is on its way. */
  static async open(waiting: () => void): Promise<Relay> {
    return new Relay(await listen(), await listen(), waiting);
  }

  close(): void {
    for (const s of this.servers) s.close();
    for (const s of this.sockets) s.destroy();
  }

  private arrived(socket: Socket, own: Socket[], others: Socket[]): void {
    this.sockets.add(socket);
    socket.setNoDelay(true).pause();
    socket.on("error", () => {});
    socket.on("close", () => {
      this.sockets.delete(socket);
      if (own.includes(socket)) own.splice(own.indexOf(socket), 1);
    });
    const other = others.shift();
    if (other) this.join(own === this.jvms ? socket : other, own === this.jvms ? other : socket);
    else {
      own.push(socket);
      if (own === this.jvms) this.waiting();
    }
  }

  private join(jvm: Socket, debuggerSocket: Socket): void {
    for (const [from, to] of [[jvm, debuggerSocket], [debuggerSocket, jvm]] as const) {
      from.pipe(to);
      from.on("close", () => to.end());
    }
  }
}

function listen(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}
