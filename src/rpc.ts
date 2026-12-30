import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Problem } from "./model.ts";

/** An error jpm answered with; `problem` says where and what to do, when jpm knows. */
export class JpmError extends Error {
  readonly problem?: Problem;

  constructor(message: string, problem?: Problem) {
    super(message);
    this.problem = problem;
  }

  get text(): string {
    return this.problem?.hint ? `${this.message} (${this.problem.hint})` : this.message;
  }
}

/** Splits a stream of `Content-Length` framed JSON messages, however the chunks fall. */
export class Frames {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const out: unknown[] = [];
    for (;;) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) return out;
      const length = Number(/content-length: *(\d+)/i.exec(this.buffer.toString("latin1", 0, end))?.[1]);
      if (!Number.isInteger(length)) throw new JpmError("jpm api sent a message without a length");
      const start = end + 4;
      if (this.buffer.length < start + length) return out;
      out.push(JSON.parse(this.buffer.toString("utf8", start, start + length)));
      this.buffer = this.buffer.subarray(start + length);
    }
  }

  static encode(message: unknown): string {
    const text = JSON.stringify(message);
    return `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`;
  }
}

interface Waiting {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

/** One `jpm api` process, speaking the jpm protocol (docs/protocol.md in jpm). */
export class JpmApi {
  readonly methods = new Set<string>();
  jpmVersion = "";
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, Waiting>();
  private readonly frames = new Frames();
  private next = 0;
  private stderr = "";
  private ended?: Error;

  private constructor(exe: string, dir: string, log: (line: string) => void) {
    this.process = spawn(exe, ["api"], { cwd: dir, windowsHide: true, shell: /\.cmd$/i.test(exe) });
    this.process.on("error", (e) => this.end(new JpmError(`jpm could not be started: ${e.message}`)));
    this.process.on("close", (code) => this.end(new JpmError(this.stderr.trim() || `jpm api ended with exit code ${code}`)));
    this.process.stdin.on("error", () => {});
    this.process.stderr.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-4000);
    });
    this.process.stdout.on("data", (d: Buffer) => {
      try {
        for (const m of this.frames.push(d)) this.receive(m as Record<string, any>, log);
      } catch (e) {
        this.end(e as Error);
        this.process.kill();
      }
    });
  }

  static async start(exe: string, dir: string, version: string, log: (line: string) => void): Promise<JpmApi> {
    const api = new JpmApi(exe, dir, log);
    try {
      const hello = await api.request<{ jpmVersion: string; methods: string[] }>("initialize", {
        protocolVersion: "1.10",
        client: { name: "jpm-vscode", version },
      });
      api.jpmVersion = hello.jpmVersion;
      for (const m of hello.methods) api.methods.add(m);
      return api;
    } catch (e) {
      api.close();
      throw e;
    }
  }

  request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (this.ended) return Promise.reject(this.ended);
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (r: unknown) => void, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
      signal?.addEventListener("abort", () => this.send({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } }), { once: true });
    });
  }

  close(): void {
    if (this.ended) return;
    this.send({ jsonrpc: "2.0", method: "exit" });
    this.process.stdin.end();
  }

  private send(message: unknown): void {
    if (this.process.stdin.writable) this.process.stdin.write(Frames.encode(message));
  }

  private receive(m: Record<string, any>, log: (line: string) => void): void {
    if (m.method === "log") log(`${m.params?.level}: ${m.params?.message}`);
    const waiting = typeof m.id === "number" ? this.waiting.get(m.id) : undefined;
    if (!waiting) return;
    this.waiting.delete(m.id);
    if (m.error) waiting.reject(new JpmError(m.error.message, m.error.data?.message ? m.error.data : undefined));
    else waiting.resolve(m.result);
  }

  private end(why: Error): void {
    if (this.ended) return;
    this.ended = why;
    for (const w of this.waiting.values()) w.reject(why);
    this.waiting.clear();
  }
}
