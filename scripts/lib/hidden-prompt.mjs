// Asks questions in the terminal. Secret answers are never shown, and terminal paste marks are removed.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export function prompt() {
  let hidden = false;
  const output = new Writable({ write(chunk, _encoding, done) { if (!hidden) process.stdout.write(chunk); done(); } });
  const lines = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  const queue = []; const waiting = [];
  lines.on('line', (line) => (waiting.length ? waiting.shift()(line) : queue.push(line)));
  lines.on('close', () => { while (waiting.length) waiting.shift()(''); });
  return {
    close: () => lines.close(),
    async ask(question, secret = false) {
      process.stdout.write(question); hidden = secret;
      const answer = await new Promise((resolve) => (queue.length ? resolve(queue.shift()) : waiting.push(resolve)));
      hidden = false; if (secret) process.stdout.write('\n');
      return answer.replace(/\u001b?\[20[01]~/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    },
  };
}
