import { SupabaseConversationStore } from '../../src/supabase-store.js';
import { createEvolutionWebhook } from '../../src/webhook.js';
import { loadConfig } from '../../src/settings.js';

const required = ['EVOLUTION_API_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_INSTANCE', 'WEBHOOK_SECRET'];
const missing = required.filter((key) => !process.env[key]);

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

let configurationError = missing.length ? `Faltan variables de Evolution API: ${missing.join(', ')}.` : null;
let config = null;
if (!configurationError) {
  try { config = loadConfig(); } catch (error) { configurationError = error.message; }
}

const store = supabaseUrl && supabaseServiceRoleKey
  ? new SupabaseConversationStore({ url: supabaseUrl, serviceRoleKey: supabaseServiceRoleKey })
  : null;
const handler = !configurationError && store
  ? createEvolutionWebhook({
      store,
      settings: config.settings,
      evolution: config.evolution,
      webhookSecret: config.webhookSecret,
      calendar: config.calendar,
      loadCatalog: config.shopMenu ? () => store.loadCatalog() : undefined
    })
  : null;

export default async function evolutionWebhook(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  if (configurationError) {
    console.error(configurationError);
    return res.status(500).json({ ok: false, error: 'Configuración incompleta.' });
  }
  if (!handler) {
    console.error('Faltan variables de Supabase.');
    return res.status(500).json({ ok: false, error: 'Almacenamiento no configurado.' });
  }
  return handler(req, res);
}
