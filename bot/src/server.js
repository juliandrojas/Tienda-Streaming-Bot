import 'dotenv/config';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { SupabaseConversationStore } from './supabase-store.js';
import { createEvolutionWebhook } from './webhook.js';
import { hasValidWebhookSecret, requireAdmin } from './security.js';
import { loadConfig } from './settings.js';

const required = [
  'EVOLUTION_API_URL',
  'EVOLUTION_API_KEY',
  'EVOLUTION_INSTANCE',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'WEBHOOK_SECRET'
];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) throw new Error(`Faltan variables en .env: ${missing.join(', ')}. Copia .env.example como .env.`);

const { settings, evolution, calendar, webhookSecret, shopMenu } = loadConfig();
const store = new SupabaseConversationStore({
  url: process.env.SUPABASE_URL,
  serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY
});

const app = express();
app.disable('x-powered-by');
app.get('/health', (_req, res) => res.json({ ok: true }));

// El secreto se revisa ANTES de leer el cuerpo: así nadie sin el secreto puede
// obligar al servidor a procesar cuerpos grandes. El límite cubre webhooks con
// adjuntos en base64 (Vercel admite hasta 4,5 MB).
app.post(
  '/webhook/evolution',
  (req, res, next) => (hasValidWebhookSecret(req, webhookSecret) ? next() : res.status(401).json({ ok: false, error: 'Webhook no autorizado.' })),
  express.json({ limit: '4mb' }),
  createEvolutionWebhook({ store, evolution, settings, webhookSecret, calendar, loadCatalog: shopMenu ? () => store.loadCatalog() : undefined })
);

app.use('/admin', express.static(fileURLToPath(new URL('../public/admin', import.meta.url))));
app.get('/api/admin/requests', async (req, res) => {
  if (!requireAdmin(req, res, process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD)) return;
  try { res.json({ ok: true, requests: await store.listRequests() }); } catch (error) { console.error('Panel:', error.message); res.status(500).json({ ok: false, error: 'No se pudieron cargar las solicitudes.' }); }
});
app.post('/api/admin/backup', async (req, res) => {
  if (!requireAdmin(req, res, process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD)) return;
  try { res.json({ ok: true, requests: await store.createBackup() }); } catch (error) { console.error('Copia:', error.message); res.status(500).json({ ok: false, error: 'No se pudo crear la copia.' }); }
});

// Mantenimiento diario en Docker (en Vercel lo hace el cron de vercel.json):
// copia de seguridad y retención de datos personales.
async function dailyMaintenance() {
  try {
    await store.createBackup();
    await store.purgeExpired({ retention: loadConfig().retention });
  } catch (error) {
    console.error('Mantenimiento diario:', error.message);
  }
}
setInterval(dailyMaintenance, 24 * 60 * 60 * 1000).unref();

app.listen(process.env.PORT ?? 3000, () => console.log(`Bot listo en puerto ${process.env.PORT ?? 3000}`));
