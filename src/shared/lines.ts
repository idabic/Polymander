// Reads and writes the messages on the hub's socket. protocol.ts lists them.
import type { Socket } from 'node:net';

const MAX_LINE = 64 * 1024 * 1024;

/**
 * Calls `onValue` for each JSON line that arrives on the socket. A line that is not JSON, or that never ends, closes the
 * connection: only a program that speaks another language sends that, and the lines after it could not be trusted either.
 */
export function readLines(socket: Socket, onValue: (value: unknown) => void): void {
  let parts: string[] = [];
  let size = 0;
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string | Buffer) => {
    let rest = String(chunk);
    for (let cut = rest.indexOf('\n'); cut >= 0; cut = rest.indexOf('\n')) {
      const line = parts.join('') + rest.slice(0, cut);
      parts = [];
      size = 0;
      rest = rest.slice(cut + 1);
      if (!line.trim()) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        socket.destroy();
        return;
      }
      onValue(value);
    }
    if (rest) {
      parts.push(rest);
      size += rest.length;
      if (size > MAX_LINE) socket.destroy();
    }
  });
}

export function writeLine(socket: Socket, value: unknown): void {
  if (!socket.destroyed) socket.write(JSON.stringify(value) + '\n');
}
