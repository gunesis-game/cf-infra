/** Puts a JSON value and a body of bytes into one message: the length of the JSON in four bytes, the JSON, and the body. */
export class RelayFrames {
  encode(head: object, body: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
    const text = new TextEncoder().encode(JSON.stringify(head));
    const frame = new Uint8Array(4 + text.length + body.length);
    new DataView(frame.buffer).setUint32(0, text.length);
    frame.set(text, 4);
    frame.set(body, 4 + text.length);
    return frame;
  }

  /** Undefined if it is not such a message. The body is a part of `data`, and not a copy. */
  decode(data: unknown): { head: Record<string, unknown>; body: Uint8Array } | undefined {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 4) return undefined;
    const length = new DataView(data).getUint32(0);
    if (length > data.byteLength - 4) return undefined;
    try {
      const head = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)));
      return typeof head === 'object' && head !== null ? { head, body: new Uint8Array(data, 4 + length) } : undefined;
    } catch {
      return undefined;
    }
  }
}
