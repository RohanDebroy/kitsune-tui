import { createServer, type Server, type Socket } from "node:net";
import { unlinkSync } from "node:fs";
import type { MpvHandle, MpvLauncher } from "../src/services/playback";

export type FakeBehavior = "ok" | "exit-early" | "error-early" | "ignore-term" | "slow-load";

interface LaunchRecord {
  ipcSocket: string;
  url: string;
  startSec?: number;
  title?: string;
}

/** In-process fake mpv: unix-socket JSON IPC server speaking just enough of mpv's protocol. */
export class FakeMpv {
  launches: LaunchRecord[] = [];
  killSignals: string[][] = [];
  liveHandles = 0;
  maxLiveHandles = 0;
  servers: FakeMpvServer[] = [];

  constructor(private readonly behaviorFor?: (launchIndex: number) => FakeBehavior) {}

  get launcher(): MpvLauncher {
    return {
      launch: async (args: LaunchRecord): Promise<MpvHandle> => {
        const index = this.launches.length;
        this.launches.push({ ...args });
        this.killSignals.push([]);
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

        const server = new FakeMpvServer(args.ipcSocket, args.url);
        server.timePos = args.startSec ?? 0;
        server.errorEarly = behavior === "error-early";
        server.ignoreQuit = behavior === "ignore-term";
        server.fileLoadedDelayMs = behavior === "slow-load" ? 1_200 : 10;
        this.servers.push(server);
        server.onClose = finish;
        await server.ready;
        return {
          waitExit: () => exited,
          kill: (signal?: string) => {
            this.killSignals[index]?.push(signal ?? "SIGTERM");
            if (behavior === "ignore-term") {
              if (signal === "SIGKILL") {
                void server.close().then(finish);
              }
              return; // SIGTERM (and quit) ignored — wedged process
            }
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
  /** Interleaved send/recv log for ordering assertions: "send:<event>" / "recv:<command>". */
  eventsLog: string[] = [];
  timePos = 0;
  duration = 1200;
  paused = false;
  volume = 80;
  chapters: { title: string; time: number }[] | null = null;
  onClose: (() => void) | null = null;
  errorEarly = false;
  ignoreQuit = false;
  fileLoadedDelayMs = 10;
  #server: Server;
  #sockets = new Set<Socket>();
  #buffer = "";
  #closed = false;

  playlist: string[] = [];
  playlistPos = 0;

  constructor(
    private readonly socketPath: string,
    initialUrl?: string,
  ) {
    if (initialUrl) this.playlist = [initialUrl];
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
    if (this.errorEarly) {
      setTimeout(() => this.#send({ event: "end-file", reason: "error", error: "HTTP 403 segment" }), 10);
      return;
    }
    // mpv emits file-loaded after the file is ready — shortly after connect.
    setTimeout(() => this.#send({ event: "file-loaded" }), this.fileLoadedDelayMs);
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
    this.eventsLog.push(`recv:${String(cmd[0])}`);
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
      this.timePos = b === "absolute" ? Math.max(0, a) : Math.max(0, this.timePos + a);
      this.#sendProp("time-pos", this.timePos);
    }
    if (op === "set_property" && a === "volume" && typeof b === "number") {
      this.volume = b;
      this.#sendProp("volume", this.volume);
    }
    if (op === "loadfile" && typeof a === "string") {
      const mode = b;
      if (mode === "append") {
        this.playlist.push(a);
      } else if (mode === "insert-at" && typeof cmd[3] === "number") {
        const at = Math.max(0, Math.min(this.playlist.length, cmd[3] as number));
        this.playlist.splice(at, 0, a);
        if (at <= this.playlistPos) {
          this.playlistPos++;
          this.#sendProp("playlist-current-pos", this.playlistPos);
        }
      }
    }
    if (op === "playlist-remove" && typeof a === "number") {
      if (a >= 0 && a < this.playlist.length) {
        this.playlist.splice(a, 1);
        if (a < this.playlistPos) this.playlistPos--;
        this.#sendProp("playlist-current-pos", this.playlistPos);
      }
    }
    if (op === "playlist-move" && typeof a === "number" && typeof b === "number") {
      if (a >= 0 && a < this.playlist.length && b >= 0 && b < this.playlist.length) {
        const [moved] = this.playlist.splice(a, 1);
        this.playlist.splice(b, 0, moved!);
        if (this.playlistPos === a) this.playlistPos = b;
        else if (a < this.playlistPos && this.playlistPos <= b) this.playlistPos--;
        else if (b <= this.playlistPos && this.playlistPos < a) this.playlistPos++;
        this.#sendProp("playlist-current-pos", this.playlistPos);
      }
    }
    if (op === "playlist-next") this.#advance(1);
    if (op === "playlist-prev") this.#advance(-1);
    if (op === "quit" && !this.ignoreQuit) {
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
      case "chapter-list":
        return this.chapters;
      case "playlist-current-pos":
        return this.playlistPos;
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
    const ev = (obj as { event?: unknown }).event;
    if (typeof ev === "string") this.eventsLog.push(`send:${ev}`);
    const line = `${JSON.stringify(obj)}\n`;
    for (const s of this.#sockets) s.write(line);
  }

  #sendProp(name: string, data: unknown): void {
    this.#send({ event: "property-change", name, data });
  }

  #emitFileLoadedDelayed(): void {
    if (this.fileLoadedDelayMs > 10) {
      setTimeout(() => this.#send({ event: "file-loaded" }), this.fileLoadedDelayMs);
    } else {
      this.#send({ event: "file-loaded" });
    }
  }

  #advance(dir: 1 | -1): void {
    const next = Math.max(0, Math.min(this.playlist.length - 1, this.playlistPos + dir));
    if (next === this.playlistPos) return;
    this.playlistPos = next;
    this.timePos = 0;
    this.#send({ event: "end-file", reason: "stop" });
    this.#sendProp("playlist-current-pos", next);
    this.#emitFileLoadedDelayed();
    this.#sendProp("time-pos", 0);
  }

  /** Simulate clicking next/prev in mpv's on-screen controller. */
  emitOscNext(): void {
    this.#advance(1);
  }

  emitOscPrev(): void {
    this.#advance(-1);
  }

  /** Natural EOF with a next entry queued in mpv's own playlist: mpv advances itself. */
  emitEofAdvance(): void {
    if (this.playlistPos >= this.playlist.length - 1) {
      this.emitEof();
      return;
    }
    this.timePos = this.duration;
    this.#send({ event: "end-file", reason: "eof" });
    this.playlistPos++;
    this.timePos = 0;
    this.#sendProp("playlist-current-pos", this.playlistPos);
    this.#emitFileLoadedDelayed();
    this.#sendProp("time-pos", 0);
  }

  emitTimePos(sec: number): void {
    this.timePos = sec;
    this.#sendProp("time-pos", sec);
  }

  emitChapters(): void {
    this.#sendProp("chapter-list", this.chapters);
  }

  emitError(message: string): void {
    this.#send({ event: "end-file", reason: "error", error: message });
  }

  emitEof(): void {
    this.timePos = this.duration;
    this.#sendProp("time-pos", this.timePos);
    this.#send({ event: "end-file", reason: "eof" });
    // Real mpv (no --keep-open) terminates at EOF — emulate shortly after.
    setTimeout(() => {
      void this.closeFromOutside();
    }, 30);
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
