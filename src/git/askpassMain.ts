// Invoked by git (GIT_ASKPASS / SSH_ASKPASS) to ask the extension for credentials.
import * as net from 'node:net';

const pipe = process.env.IDEM_GIT_ASKPASS_PIPE;
const request = process.argv.slice(2).join(' ');

if (!pipe) {
  process.exit(1);
}

const socket = net.connect(pipe, () => socket.write(JSON.stringify({ request }) + '\n'));
let data = '';
socket.setEncoding('utf8');
socket.on('data', d => { data += d; });

socket.on('end', () => {
  try {
    const res = JSON.parse(data) as { value?: string };
    if (res.value === undefined) {
      process.exit(1);
    }

    process.stdout.write(res.value + '\n');
    process.exit(0);
  } catch {
    process.exit(1);
  }
});

socket.on('error', () => process.exit(1));
