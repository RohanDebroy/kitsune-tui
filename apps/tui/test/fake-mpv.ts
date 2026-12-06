import { createServer, type Server, type Socket } from "node:net";
import { unlinkSync } from "node:fs";
import type { MpvHandle, MpvLauncher } from "../src/services/playback";

export type FakeBehavior = "ok" | "exit-early";

interface LaunchRecord {
  ipcSocket: string;
  url: string;
  startSec?: number;
  title?: string;
}

/** In-process fake mpv: unix-socket JSON IPC server speaking just enough of mpv's protocol. */
export class FakeMpv {
  launches: LaunchRecord[] = [];
  liveHandles = 0;
  maxLiveHandles = 0;
  servers: FakeMpvServer[] = [];

  constructor(private readonly behaviorFor?: (launchIndex: number) => FakeBehavior) {}

  get launcher(): MpvLauncher {
    return {
      launch: async (args: LaunchRecord): Promise<MpvHandle> => {
        const index = this.launches.length;
        this.launches.push({ ...args });
        this.liveHandles++;
        this.maxLiveHandles = Math.max(this.maxLiveHandles, this.liveHandles);

        let resolveExit: (code: number) => void = () => {};
        const exited = new Promise<number>((resolve) => {
          resolveExit = resolve;
        });
        let closed = false;
        const finish = () => {
          if (closed) return;
          closed = true;
          this.liveHandles--;
          resolveExit(0);
        };

        const behavior = this.behaviorFor?.(index) ?? "ok";
        if (behavior === "exit-early") {
          setTimeout(finish, 15);
          return {
            waitExit: () => exited,
            kill: () => finish(),
          };
        }

        const server = new FakeMpvServer(args.ipcSocket);
        this.servers.push(server);
        server.onClose = finish;
        await server.ready;
        return {
          waitExit: () => exited,
          kill: () => {
            void server.close().then(finish);
          },
        };
      },
    };
  }

  lastServer(): FakeMpvServer {
    const s = this.servers[this.servers.length - 1];
    if (!s) throw new Error("no fake server launched");
    return s;
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.servers.map((s) => s.close()));
    this.servers = [];
  }
}

export class FakeMpvServer {
  readonly ready: Promise<void>;
  commands: unknown[][] = [];
  timePos = 0;
  duration = 1200;
  paused = false;
  volume = 80;
  onClose: (() => void) | null = null;
  #server: Server;
  #sockets = new Set<Socket>();
  #buffer = "";
  #closed = false;

  constructor(private readonly socketPath: string) {
    try {
      unlinkSync(socketPath);
    } catch {}
    this.#server = createServer((socket) => this.#onConnection(socket));
    this.ready = new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(socketPath, () => resolve());
    });
  }

  #onConnection(socket: Socket): void {
    this.#sockets.add(socket);
    socket.on("data", (chunk: Buffer) => {
      this.#buffer += chunk.toString();
      let idx: number;
      while ((idx = this.#buffer.indexOf("\n")) >= 0) {
        const line = this.#buffer.slice(0, idx).trim();
        this.#buffer = this.#buffer.slice(idx + 1);
        if (line) this.#onLine(line);
      }
    });
    socket.on("close", () => this.#sockets.delete(socket));
    socket.on("error", () => {});
    // mpv emits file-loaded after the file is ready — shortly after connect.
    setTimeout(() => this.#send({ event: "file-loaded" }), 10);
  }

  #onLine(line: string): void {
    let msg: { command?: unknown[]; request_id?: number };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return;
    }
    if (!Array.isArray(msg.command)) return;
    const cmd = msg.command as [string, ...unknown[]];
    this.commands.push(cmd);
    const [op, a, b] = cmd;
    if (op === "observe_property" && typeof a === "number" && typeof b === "string") {
      this.#send({ request_id: 0, error: "success" });
      this.#send({ event: "property-change", id: a, name: b, data: this.#propValue(b) });
      return;
    }
    if (op === "cycle" && a === "pause") {
      this.paused = !this.paused;
      this.#sendProp("pause", this.paused);
    }
    if (op === "seek" && typeof a === "number") {
      this.timePos = Math.max(0, this.timePos + a);
      this.#sendProp("time-pos", this.timePos);
    }
    if (op === "set_property" && a === "volume" && typeof b === "number") {
      this.volume = b;
      this.#sendProp("volume", this.volume);
    }
    if (op === "quit") {
      // Real mpv exits on quit: drop connections and shut the server down.
      setTimeout(() => {
        void this.closeFromOutside();
      }, 5);
    }
    this.#send({ request_id: msg.request_id ?? 0, error: "success" });
  }

  #propValue(name: string): unknown {
    switch (name) {
      case "time-pos":
        return this.timePos;
      case "duration":
        return this.duration;
      case "pause":
        return this.paused;
      case "volume":
        return this.volume;
      case "eof-reached":
        return false;
      case "track-list":
        return [
          { id: 1, type: "video", title: "main" },
          { id: 2, type: "audio", title: "Japanese", selected: true },
          { id: 3, type: "sub", title: "English", selected: true },
        ];
      default:
        return null;
    }
  }

  #send(obj: unknown): void {
    const line = `${JSON.stringify(obj)}\n`;
    for (const s of this.#sockets) s.write(line);
  }

  #sendProp(name: string, data: unknown): void {
    this.#send({ event: "property-change", name, data });
  }

  emitTimePos(sec: number): void {
    this.timePos = sec;
    this.#sendProp("time-pos", sec);
  }

  emitEof(): void {
    this.timePos = this.duration;
    this.#sendProp("time-pos", this.timePos);
    this.#send({ event: "end-file", reason: "eof" });
  }

  /** Simulate the user closing the mpv window: sockets die, server goes away. */
  async closeFromOutside(): Promise<void> {
    for (const s of this.#sockets) s.destroy();
    await this.close();
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const s of this.#sockets) s.destroy();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
    this.onClose?.();
  }
}
