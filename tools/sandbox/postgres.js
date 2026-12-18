// PostgreSQL local del entorno de prueba: sus datos viven en .prueba/base y solo escucha en este equipo.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const PACKAGES = { win32: 'windows', darwin: 'darwin', linux: 'linux' };

async function binaries() {
  const name = `@embedded-postgres/${PACKAGES[process.platform]}-${process.arch}`;
  try {
    return await import(name);
  } catch {
    throw new Error(`Falta el PostgreSQL de prueba (${name}). Ejecuta «npm install» y vuelve a intentarlo.`);
  }
}

// stdio va a un archivo: pg_ctl deja un proceso vivo que, con una tubería, nunca dejaría terminar la espera.
function run(file, args, log) {
  return new Promise((resolve) => {
    const out = fs.openSync(log, 'a');
    const child = spawn(file, args, { stdio: ['ignore', out, out], windowsHide: true });
    const done = (code) => { fs.closeSync(out); resolve(code); };
    child.on('error', () => done(-1));
    child.on('exit', done);
  });
}

export async function startPostgres({ dataDir, logFile, port }) {
  const { initdb, pg_ctl: pgCtl } = await binaries();
  // El servidor lleva su propio registro: Windows no deja que dos procesos escriban en el mismo archivo.
  const serverLog = logFile.replace(/\.log$/, '-servidor.log');
  const fail = (what) => new Error(`${what} Revisa ${logFile}`);
  if (!fs.existsSync(`${dataDir}/PG_VERSION`)) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    const code = await run(initdb, ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'], logFile);
    if (code !== 0) throw fail('No se pudo crear la base de prueba.');
  }
  // Si quedó encendida de una sesión que se cerró de golpe, se apaga antes.
  if (await run(pgCtl, ['status', '-D', dataDir], logFile) === 0) await run(pgCtl, ['stop', '-D', dataDir, '-m', 'fast', '-w'], logFile);
  const code = await run(pgCtl, ['start', '-D', dataDir, '-w', '-l', serverLog, '-o', `-p ${port} -c listen_addresses=127.0.0.1`], logFile);
  if (code !== 0) throw fail(`No se pudo encender la base de prueba en el puerto ${port}.`);
  return { stop: () => run(pgCtl, ['stop', '-D', dataDir, '-m', 'fast', '-w'], logFile) };
}
