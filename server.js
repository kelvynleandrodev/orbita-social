// Servidor da Órbita.
// Ele é propositalmente "fino": entrega os arquivos do app (HTML/CSS/JS) e a
// configuração pública (Firebase + Client ID público do Google Drive).
// Toda a lógica de dados acontece no navegador falando direto com o Firestore
// (protegido por firestore.rules) e com o Google Drive via Resumable Upload.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

// Lê GOOGLE_CLIENT_ID / VITE_GOOGLE_CLIENT_ID do ambiente ou .env local (se existir)
function readGoogleClientId() {
  const fromEnv = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '';
  if (fromEnv && !fromEnv.startsWith('YOUR_CLIENT_ID')) return fromEnv.trim();
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:VITE_GOOGLE_CLIENT_ID|GOOGLE_CLIENT_ID)\s*=\s*(.+?)\s*$/);
      if (m) {
        const val = m[1].replace(/^['"]|['"]$/g, '').trim();
        if (val && !val.startsWith('YOUR_CLIENT_ID')) return val;
      }
    }
  } catch {}
  return '';
}

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Necessário para os popups de login (Firebase Auth e GSI) se comunicarem com a página.
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.get('/firebase-applet-config.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'firebase-applet-config.json'));
});

const DEFAULT_DRIVE_FOLDER_ID = '1RVxjkk201bormKhBtO2zgQfJ3OYNSApz';

app.get('/app-config.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    googleClientId: readGoogleClientId(),
    driveFolderId: (process.env.GOOGLE_DRIVE_FOLDER_ID || DEFAULT_DRIVE_FOLDER_ID).trim(),
  });
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    index: 'index.html',
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=3600');
    },
  })
);

// Evita devolver HTML 200 para assets/scripts inexistentes.
app.get(/^\/(js|assets)\//, (_req, res) => res.status(404).type('text/plain').send('Not found'));
app.get(/\.(js|css|map|json|ico|png|jpg|jpeg|webp|svg|woff2?)$/i, (_req, res) =>
  res.status(404).type('text/plain').send('Not found')
);

// Single Page App: qualquer outra rota devolve o index.html.
app.get('*', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Órbita rodando em http://localhost:${PORT}`);
});
