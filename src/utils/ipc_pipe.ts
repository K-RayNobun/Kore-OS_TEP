import * as net from "node:net";
import * as fs from "node:fs";

export type IpcFrame = Record<string, unknown>;
export type Broadcaster = (frame: IpcFrame) => void;
export const IPC_SOCKET_PATH = process.env.KORE_IPC_SOCKET || "/tmp/kore-os.sock";

/** A frame larger than this is refused and its connection dropped. */
const MAX_FRAME_BYTES = 1024 * 1024;
/** A consumer that stops reading gets disconnected instead of buffering without limit. */
const MAX_WRITE_BACKLOG_BYTES = 8 * 1024 * 1024;
const MAX_TYPE_LENGTH = 64;
const MAX_SESSION_ID_LENGTH = 128;

function generateCorrelationId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Structural check applied before a frame reaches the engine: object, short string
 * type, optional session id and payload object. Field-level validation of each
 * frame type is done by the handler (ipc_frame_schema).
 */
export function isWellFormedFrame(frame: unknown): frame is IpcFrame {
  if (!isPlainObject(frame)) return false;
  if (typeof frame.type !== "string" || frame.type.length === 0 || frame.type.length > MAX_TYPE_LENGTH) return false;
  if (frame.session_id !== undefined && (typeof frame.session_id !== "string" || frame.session_id.length > MAX_SESSION_ID_LENGTH)) return false;
  if (frame.payload !== undefined && !isPlainObject(frame.payload)) return false;
  return true;
}

/** A socket file is removed only when it is a socket nobody is listening on. */
export async function removeStaleSocket(socketPath = IPC_SOCKET_PATH): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(socketPath);
  } catch (error: any) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!stat.isSocket()) {
    throw new Error(`${socketPath} exists and is not a socket; refusing to remove it`);
  }
  await new Promise<void>((resolve, reject) => {
    const probe = net.connect(socketPath);
    // A connection that succeeds means another engine owns the socket.
    probe.once("connect", () => {
      probe.destroy();
      reject(new Error(`Another engine is already listening on ${socketPath}`));
    });
    probe.once("error", () => {
      probe.destroy();
      try {
        fs.unlinkSync(socketPath);
      } catch (unlinkError: any) {
        reject(new Error(`Cannot remove stale socket ${socketPath}: ${unlinkError.message}`));
        return;
      }
      resolve();
    });
  });
}

function socketMode(): number {
  const parsed = Number.parseInt(process.env.KORE_IPC_SOCKET_MODE || "0600", 8);
  return Number.isFinite(parsed) ? parsed & 0o777 : 0o600;
}

export class IpcPipe {
  private server: net.Server | null = null;
  private readonly clients = new Set<net.Socket>();
  private frameHandler: Broadcaster | null = null;

  public async start(): Promise<void> {
    if (this.server) return;
    await removeStaleSocket();
    const server = this.createServer();
    this.server = server;
    server.on("error", (error) => {
      console.error("[IPC_PIPE] Server error:", (error as NodeJS.ErrnoException).code || error.message);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(IPC_SOCKET_PATH, () => {
        server.off("error", reject);
        try {
          fs.chmodSync(IPC_SOCKET_PATH, socketMode());
        } catch (error: any) {
          console.error("[IPC_PIPE] Cannot restrict socket permissions:", error.message);
        }
        console.error(`[IPC_PIPE] Server listening on ${IPC_SOCKET_PATH}`);
        resolve();
      });
    });
  }

  private createServer(): net.Server {
    return net.createServer((socket) => {
      this.clients.add(socket);
      let buffer = "";
      socket.on("close", () => this.clients.delete(socket));
      socket.on("error", () => this.dropClient(socket));
      socket.on("data", (data: Buffer) => {
        buffer += data.toString("utf8");
        if (buffer.length > MAX_FRAME_BYTES) {
          this.sendTo({ type: "nak", correlation_id: generateCorrelationId(), payload: { reason: "frame_too_large" } }, null, socket);
          this.dropClient(socket);
          return;
        }
        // Frames are newline-delimited and may be split across reads: only complete lines are handled.
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (line.trim()) this.handleLine(line, socket);
        }
      });
    });
  }

  private handleLine(line: string, socket: net.Socket): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.sendTo({ type: "nak", correlation_id: generateCorrelationId(), payload: { reason: "invalid_json" } }, null, socket);
      return;
    }
    if (!isWellFormedFrame(parsed)) {
      this.sendTo({ type: "nak", correlation_id: generateCorrelationId(), payload: { reason: "malformed_frame" } }, null, socket);
      return;
    }
    const frame: IpcFrame = parsed;
    if (frame.type !== "ack" && frame.type !== "nak") {
      const correlationId = typeof frame.correlation_id === "string" && frame.correlation_id ? frame.correlation_id : generateCorrelationId();
      this.sendTo({ type: "ack", correlation_id: correlationId }, typeof frame.session_id === "string" ? frame.session_id : null, socket);
    }
    try {
      this.frameHandler?.(frame);
    } catch (error) {
      console.error("[IPC_PIPE] Frame handler failed:", (error as Error).message);
    }
  }

  public onIncoming(handler: Broadcaster): void {
    this.frameHandler = handler;
  }

  public send(frame: IpcFrame): void {
    this.sendTo(frame, null);
  }

  /**
   * Sends to every gateway connection. The frame is tagged with sessionId, or keeps its own
   * session_id when none is given (a null would erase routing information at the gateway).
   */
  public sendTo(frame: IpcFrame, sessionId: string | null, onlySocket?: net.Socket): void {
    const correlationId = typeof frame.correlation_id === "string" && frame.correlation_id ? frame.correlation_id : generateCorrelationId();
    const resolvedSession = sessionId ?? (typeof frame.session_id === "string" ? frame.session_id : null);
    const payload = JSON.stringify({ ...frame, session_id: resolvedSession, correlation_id: correlationId }) + "\n";
    const targets = onlySocket ? [onlySocket] : Array.from(this.clients);
    for (const client of targets) {
      if (client.destroyed) {
        this.clients.delete(client);
        continue;
      }
      try {
        if (client.writableLength > MAX_WRITE_BACKLOG_BYTES) {
          this.dropClient(client);
          continue;
        }
        client.write(payload);
      } catch {
        this.dropClient(client);
      }
    }
  }

  private dropClient(client: net.Socket): void {
    this.clients.delete(client);
    client.destroy();
  }

  public ack(correlationId: string, sessionId: string | null): void {
    this.sendTo({ type: "ack", correlation_id: correlationId }, sessionId);
  }

  public nak(correlationId: string, reason: string, sessionId: string | null): void {
    this.sendTo({ type: "nak", correlation_id: correlationId, payload: { reason } }, sessionId);
  }

  public getClientCount(): number {
    return this.clients.size;
  }

  public stop(): void {
    for (const client of Array.from(this.clients)) {
      client.destroy();
    }
    this.clients.clear();
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.close();
    try {
      if (fs.lstatSync(IPC_SOCKET_PATH).isSocket()) fs.unlinkSync(IPC_SOCKET_PATH);
    } catch {
      // already gone
    }
  }
}

export const ipcPipe = new IpcPipe();
