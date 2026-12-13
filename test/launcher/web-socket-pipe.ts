import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { FakeSocket } from '../fake-socket.ts';

/** Connects the WebSocket of a launcher to the relay, over a real connection. Node.js has no WebSocket server. */
export class WebSocketPipe {
  readonly #connection: Duplex;
  readonly #receive: (message: string | ArrayBuffer) => void;
  #data = Buffer.alloc(0);
  #parts: Buffer[] = [];
  #text = false;

  constructor(connection: Duplex, key: string, socket: FakeSocket, receive: (message: string | ArrayBuffer) => void, closed: () => void) {
    this.#connection = connection;
    this.#receive = receive;
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    connection.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    connection.on('data', (part) => this.#read(part));
    connection.on('error', () => {});
    connection.on('close', closed);
    socket.connect((message) => this.#write(typeof message === 'string' ? 1 : 2, Buffer.from(message as string)), (code) => {
      this.#write(8, Buffer.from([code >> 8, code & 255]));
      connection.end();
    });
  }

  #write(type: number, content: Buffer): void {
    const head = Buffer.alloc(10);
    head[0] = 128 | type;
    if (content.length < 126) {
      head[1] = content.length;
      this.#connection.write(head.subarray(0, 2));
    } else {
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(content.length), 2);
      this.#connection.write(head);
    }
    this.#connection.write(content);
  }

  #read(part: Buffer): void {
    this.#data = Buffer.concat([this.#data, part]);
    while (this.#data.length >= 2) {
      const short = this.#data[1] & 127;
      const start = short === 127 ? 10 : short === 126 ? 4 : 2;
      if (this.#data.length < start + 4) return;
      const length = short === 127 ? Number(this.#data.readBigUInt64BE(2)) : short === 126 ? this.#data.readUInt16BE(2) : short;
      if (this.#data.length < start + 4 + length) return;
      const mask = this.#data.subarray(start, start + 4);
      const content = Buffer.from(this.#data.subarray(start + 4, start + 4 + length)).map((byte, index) => byte ^ mask[index & 3]);
      const [last, type] = [this.#data[0] >= 128, this.#data[0] & 15];
      this.#data = this.#data.subarray(start + 4 + length);
      this.#frame(last, type, Buffer.from(content));
    }
  }

  #frame(last: boolean, type: number, content: Buffer): void {
    if (type === 8) return void this.#connection.end(Buffer.from([136, 0]));
    if (type > 8) return;
    if (type !== 0) this.#text = type === 1;
    this.#parts.push(content);
    if (!last) return;
    const message = Buffer.concat(this.#parts);
    this.#parts = [];
    this.#receive(this.#text ? message.toString() : new Uint8Array(message).buffer);
  }
}
