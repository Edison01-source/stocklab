import crypto from 'node:crypto';
import type http from 'node:http';
import type net from 'node:net';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 256 * 1024; // 256 KB cukup jauh untuk payload game

export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const headerLen = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | opcode;
  if (len < 126) {
    frame[1] = len;
  } else if (len < 65536) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(frame, headerLen);
  return frame;
}

export function encodeTextFrame(text: string): Buffer {
  const len = Buffer.byteLength(text, 'utf8');
  const headerLen = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x81; // FIN + text opcode
  if (len < 126) {
    frame[1] = len;
  } else if (len < 65536) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  frame.write(text, headerLen, len, 'utf8');
  return frame;
}

export class WsClient {
  public readonly id: string;
  private socket: net.Socket;
  private buffer: Buffer = Buffer.alloc(0);
  private fragmentedOpcode: number | null = null;
  private fragmentedChunks: Buffer[] = [];
  private closed = false;
  public isAlive = true;

  private messageHandlers: Array<(data: string) => void> = [];
  private closeHandlers: Array<() => void> = [];

  constructor(socket: net.Socket) {
    this.id = crypto.randomBytes(6).toString('hex');
    this.socket = socket;

    this.socket.on('data', (chunk: Buffer) => this.handleData(chunk));
    this.socket.on('close', () => this.markClosed());
    this.socket.on('error', () => this.markClosed());
  }

  public onMessage(handler: (data: string) => void): void {
    this.messageHandlers.push(handler);
  }

  public onClose(handler: () => void): void {
    this.closeHandlers.push(handler);
  }

  public sendRawFrame(frame: Buffer): void {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(frame);
    } catch {
      this.markClosed();
    }
  }

  public sendText(text: string): void {
    if (this.closed || this.socket.destroyed) return;
    this.sendRawFrame(encodeTextFrame(text));
  }

  public sendJson(obj: unknown): void {
    if (this.closed || this.socket.destroyed) return;
    this.sendRawFrame(encodeTextFrame(JSON.stringify(obj)));
  }

  public ping(): void {
    if (this.closed || this.socket.destroyed) return;
    this.sendFrame(0x9, Buffer.alloc(0));
  }

  public close(code = 1000): void {
    if (this.closed) return;
    const payload = Buffer.allocUnsafe(2);
    payload.writeUInt16BE(code, 0);
    this.sendFrame(0x8, payload);
    this.socket.end();
    this.markClosed();
  }

  private sendFrame(opcode: number, payload: Buffer): void {
    if (this.closed || this.socket.destroyed) return;
    this.sendRawFrame(encodeFrame(opcode, payload));
  }

  private handleData(chunk: Buffer): void {
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_PAYLOAD_BYTES * 2) {
      this.close(1009);
      return;
    }

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009);
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameLen = offset + maskLen + payloadLen;
      if (this.buffer.length < frameLen) return;

      let maskKey: Buffer | null = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = Buffer.from(
        this.buffer.subarray(offset, offset + payloadLen)
      );
      this.buffer = this.buffer.subarray(frameLen);

      if (maskKey) {
        for (let i = 0; i < rawPayload.length; i++) {
          rawPayload[i] ^= maskKey[i & 3];
        }
      }

      this.processFrame(fin, opcode, rawPayload);
    }
  }

  private processFrame(fin: boolean, opcode: number, payload: Buffer): void {
    // Control frames
    if (opcode === 0x8) {
      this.close(1000);
      return;
    }
    if (opcode === 0x9) {
      this.sendFrame(0xa, payload);
      return;
    }
    if (opcode === 0xa) {
      this.isAlive = true;
      return;
    }

    // Data frames (supports fragmentation)
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        if (opcode === 0x1) {
          this.emitMessage(payload.toString('utf8'));
        }
      } else {
        this.fragmentedOpcode = opcode;
        this.fragmentedChunks = [payload];
      }
    } else if (opcode === 0x0 && this.fragmentedOpcode !== null) {
      this.fragmentedChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this.fragmentedChunks);
        const orig = this.fragmentedOpcode;
        this.fragmentedOpcode = null;
        this.fragmentedChunks = [];
        if (orig === 0x1) {
          this.emitMessage(full.toString('utf8'));
        }
      }
    }
  }

  private emitMessage(text: string): void {
    for (const h of this.messageHandlers) {
      h(text);
    }
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    for (const h of this.closeHandlers) {
      h();
    }
  }
}

export class SimpleWebSocketServer {
  private clients = new Set<WsClient>();
  private connectionHandlers: Array<(client: WsClient, req: http.IncomingMessage) => void> = [];
  private heartbeatTimer: NodeJS.Timeout;

  constructor(server: http.Server, path = '/ws') {
    server.on('upgrade', (req, socket, head) => {
      const reqPath = (req.url ?? '').split('?')[0];
      if (reqPath !== path) {
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (!key || typeof key !== 'string') {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const acceptKey = crypto
        .createHash('sha1')
        .update(key + WS_GUID)
        .digest('base64');

      const responseHeaders = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '\r\n',
      ].join('\r\n');

      socket.write(responseHeaders);
      const netSocket = socket as net.Socket;
      netSocket.setNoDelay(true);

      const client = new WsClient(netSocket);
      this.clients.add(client);
      client.onClose(() => {
        this.clients.delete(client);
      });

      for (const handler of this.connectionHandlers) {
        handler(client, req);
      }

      if (head && head.length > 0) {
        netSocket.unshift(head);
      }
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.close(1001);
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, 25000);
    this.heartbeatTimer.unref();
  }

  public onConnection(
    handler: (client: WsClient, req: http.IncomingMessage) => void
  ): void {
    this.connectionHandlers.push(handler);
  }

  public closeAll(): void {
    clearInterval(this.heartbeatTimer);
    for (const c of this.clients) {
      c.close(1001);
    }
    this.clients.clear();
  }
}
