import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../.env', import.meta.url));
const secret = () => randomBytes(32).toString('hex');
const databasePassword = secret();
const appPassword = secret();
// Language of the memories (pt, es or en): --language=es, otherwise the system's language, otherwise pt.
const asked = process.argv.find((a) => a.startsWith('--language='))?.split('=')[1] || Intl.DateTimeFormat().resolvedOptions().locale;
const language = ['pt', 'es', 'en'].find((code) => String(asked).toLowerCase().startsWith(code)) || 'pt';
// Time zone of the nightly curator and of backup names: this computer's, as an IANA name.
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const content = [
  '# Local credentials. Do not share or commit this file.',
  `POSTGRES_PASSWORD=${databasePassword}`,
  '# The app and the dashboard use their own database user, without superuser rights.',
  `HIPOCAMPO_DB_PASSWORD=${appPassword}`,
  `DATABASE_URL=postgresql://hipocampo:${appPassword}@postgres:5432/knowledge`,
  `MCP_API_KEY=${secret()}`,
  `DASHBOARD_PASSWORD=${secret()}`,
  '# Language of the memories: pt, es or en.',
  `MEMORY_LANGUAGE=${language}`,
  '# Time zone (IANA name, such as America/Mexico_City).',
  `TZ=${timeZone}`,
  '',
].join('\n');

const SAY = {
  pt: {
    created: `.env criado com credenciais novas, memórias em ${language} e fuso ${timeZone}. Veja a DASHBOARD_PASSWORD no próprio arquivo.`,
    kept: '.env já existe e foi preservado. Nenhuma credencial foi alterada.',
  },
  es: {
    created: `.env creado con credenciales nuevas, memorias en ${language} y zona horaria ${timeZone}. Consulta DASHBOARD_PASSWORD en el propio archivo.`,
    kept: 'El .env ya existe y se conservó. No se cambió ninguna credencial.',
  },
  en: {
    created: `.env created with new credentials, memories in ${language} and time zone ${timeZone}. Look up DASHBOARD_PASSWORD in the file itself.`,
    kept: '.env already exists and was kept. No credential was changed.',
  },
}[language];

try {
  writeFileSync(target, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  console.log(SAY.created);
} catch (error) {
  if (error.code === 'EEXIST') {
    console.log(SAY.kept);
  } else {
    throw error;
  }
}
