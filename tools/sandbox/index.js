// Terminal de prueba (npm run prueba): la aplicación contra una base PostgreSQL local, con SRI y correo simulados.
// No lee el archivo .env: nunca se conecta a la base real. Todo queda en la carpeta .prueba.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { startPostgres } from './postgres.js';
import { startFakeMail } from './fakeMail.js';
import { SRI_MODES, installFakeSri } from './fakeSri.js';

const ROOT = path.join(import.meta.dirname, '..', '..');
// Las variables PRUEBA_* permiten levantar un segundo entorno sin tocar el habitual.
const DIR = process.env.PRUEBA_DIR || path.join(ROOT, '.prueba');
const DB_PORT = Number(process.env.PRUEBA_DB_PORT) || 55432;
const PORT = Number(process.env.PRUEBA_PORT) || 3001;
// 127.0.0.1 y no localhost: así la sesión de prueba no cierra la del sistema real abierto en localhost.
const URL_APP = `http://127.0.0.1:${PORT}`;
const DATABASE_URL = `postgresql://postgres@127.0.0.1:${DB_PORT}/prueba`;

const isBusy = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

const HELP = `
  sri              muestra cómo responde el SRI simulado
  sri <modo>       lo cambia: ${Object.keys(SRI_MODES).join(', ')}
  correos          lista los correos que se habrían enviado
  sql <consulta>   ejecuta una consulta en la base de prueba
  ayuda            muestra esta lista
  salir            apaga todo (los datos se conservan)
`;

async function createDatabase() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: `postgresql://postgres@127.0.0.1:${DB_PORT}/postgres` });
  await client.connect();
  const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = 'prueba'");
  if (!rowCount) await client.query('CREATE DATABASE prueba');
  await client.end();
}

async function main() {
  if (await isBusy(PORT)) throw new Error(`El puerto ${PORT} está ocupado. ¿Ya hay otra terminal de prueba abierta?`);
  if (process.argv.includes('--limpiar')) {
    if (await isBusy(DB_PORT)) throw new Error('La base de prueba está encendida. Escribe «salir» en la otra terminal de prueba y vuelve a intentarlo.');
    fs.rmSync(DIR, { recursive: true, force: true });
    console.log('Base de prueba borrada: se crea de nuevo.');
  }
  fs.mkdirSync(DIR, { recursive: true });
  console.log('Encendiendo la base de prueba…');
  const postgres = await startPostgres({ dataDir: path.join(DIR, 'base'), logFile: path.join(DIR, 'postgres.log'), port: DB_PORT });

  let pool = null;
  let closing = false;
  const close = async (code = 0) => {
    if (closing) return;
    closing = true;
    console.log('Apagando la base de prueba…');
    await postgres.stop();
    process.exit(code);
  };
  process.on('SIGINT', () => close());
  process.on('SIGTERM', () => close());

  try {
    await createDatabase();
    let mode = 'ok';
    const mailDir = path.join(DIR, 'correos');
    const mailPort = await startFakeMail({ dir: mailDir, onMail: ({ file, recipients }) => console.log(`\n[correo simulado] para ${recipients.join(', ')} → ${file}`) });
    installFakeSri({ dir: path.join(DIR, 'sri'), getMode: () => mode });
    // Se fijan todas las variables que usa la aplicación: ninguna se hereda del sistema.
    Object.assign(process.env, {
      DATABASE_URL, PGSSL: 'false', PORT: String(PORT), APP_URL: URL_APP, SESSION_SECRET: 'prueba',
      EINVOICE_KEY: Buffer.alloc(32, 'prueba').toString('base64'),
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(mailPort), SMTP_SECURE: 'false', SMTP_USER: 'prueba@ejemplo.test', SMTP_PASS: 'prueba', SMTP_FROM: ''
    });

    const database = await import('../../src/db/index.js');
    pool = database.pool;
    pool.on('error', (err) => { if (!closing) console.error('Base de prueba:', err.message); });
    await database.ready;
    const { seed } = await import('./seed.js');
    if (await seed()) console.log('Datos de ejemplo cargados.');
    await import('../../src/app.js');

    console.log(`
  ENTORNO DE PRUEBA: base local, SRI y correo simulados
  Aplicación:  ${URL_APP}   (admin / admin123, o ventas / ventas123)
  Base:        ${DATABASE_URL}
${HELP}`);

    const commands = {
      ayuda: () => console.log(HELP),
      salir: () => close(),
      sri: (arg) => {
        if (arg && !SRI_MODES[arg]) return console.log(`Modo desconocido. Opciones: ${Object.keys(SRI_MODES).join(', ')}`);
        if (arg) mode = arg;
        return console.log(`SRI simulado: ${mode} (${SRI_MODES[mode]})`);
      },
      correos: () => {
        const files = fs.readdirSync(mailDir);
        console.log(files.length ? files.map((f) => path.join(mailDir, f)).join('\n') : 'Todavía no hay correos.');
      },
      sql: async (arg) => {
        if (!arg) return console.log('Ejemplo: sql SELECT id, number, status FROM invoices');
        const results = [await pool.query(arg)].flat();
        for (const r of results) if (r.fields?.length) console.table(r.rows);
        return console.log(`${results.at(-1).rowCount ?? 0} filas`);
      }
    };
    const terminal = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'prueba> ' });
    terminal.on('SIGINT', () => close());
    let queue = Promise.resolve();
    terminal.on('line', (line) => {
      queue = queue.then(async () => {
        const [, name = '', arg = ''] = /^\s*(\S*)\s*([\s\S]*?)\s*$/.exec(line);
        if (name && !Object.hasOwn(commands, name.toLowerCase())) console.log('Comando desconocido. Escribe «ayuda».');
        else if (name) await commands[name.toLowerCase()](arg);
      }).catch((err) => console.error(err.message)).finally(() => { if (!closing) terminal.prompt(); });
    });
    setTimeout(() => terminal.prompt(), 300);
  } catch (err) {
    console.error(err.message);
    await close(1);
  }
}

main().catch((err) => { console.error(err.message); process.exit(1); });
