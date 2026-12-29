import { SupabaseConversationStore } from '../../src/supabase-store.js';
import { isAuthorizedCron } from '../../src/security.js';
import { loadConfig } from '../../src/settings.js';

/** Tarea diaria: copia de seguridad y retención de datos personales. */
export default async function backup(req, res) {
  if (!isAuthorizedCron(req, process.env.CRON_SECRET)) return res.status(401).json({ ok: false });
  try {
    const store = new SupabaseConversationStore({ url: process.env.SUPABASE_URL, serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY });
    const requests = await store.createBackup();
    await store.purgeExpired({ retention: loadConfig().retention });
    return res.status(200).json({ ok: true, requests });
  } catch (error) {
    console.error('Copia programada:', error.message);
    return res.status(500).json({ ok: false });
  }
}
