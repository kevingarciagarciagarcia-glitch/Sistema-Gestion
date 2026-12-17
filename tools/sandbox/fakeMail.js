// Servidor de correo simulado: guarda cada mensaje como .eml y no envía nada.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export function startFakeMail({ dir, onMail }) {
  fs.mkdirSync(dir, { recursive: true });
  const server = net.createServer((socket) => {
    let buffer = '';
    let receiving = false;
    let recipients = [];
    const reply = (text) => socket.write(`${text}\r\n`);
    const readMessage = () => {
      const end = buffer.indexOf('\r\n.\r\n');
      if (end < 0) return false;
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.eml`);
      fs.writeFileSync(file, buffer.slice(0, end + 2).replace(/^\.\./gm, '.'), 'latin1');
      buffer = buffer.slice(end + 5);
      receiving = false;
      onMail({ file, recipients });
      recipients = [];
      reply('250 OK');
      return true;
    };
    const readCommand = () => {
      const end = buffer.indexOf('\r\n');
      if (end < 0) return false;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (/^EHLO/i.test(line)) reply('250-prueba\r\n250 AUTH PLAIN');
      else if (/^AUTH/i.test(line)) reply('235 OK');
      else if (/^RCPT/i.test(line)) { recipients.push(/<(.*?)>/.exec(line)?.[1]); reply('250 OK'); }
      else if (/^DATA/i.test(line)) { receiving = true; reply('354 Adelante'); }
      else if (/^QUIT/i.test(line)) { reply('221 Adiós'); socket.end(); } else reply('250 OK');
      return true;
    };
    reply('220 prueba');
    socket.on('error', () => {});
    socket.on('data', (data) => {
      buffer += data.toString('latin1');
      while (receiving ? readMessage() : readCommand());
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}
