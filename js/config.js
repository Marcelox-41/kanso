// Configuración pública de Supabase.
//
// La anon/publishable key es pública por diseño: la seguridad real vive en RLS.
// Nunca pongas aquí una service_role key.
//
// Opción 1: edita este archivo antes de desplegar.
// Opción 2: define window.__KANSO_SUPABASE__ = { url, anonKey } antes de cargar
//           la app (por ejemplo, desde un script de entorno).
const DEFAULT_SUPABASE_URL = "https://nvglxdtqqbrhcomnqkca.supabase.co";

const runtime =
  typeof window !== "undefined" && window.__KANSO_SUPABASE__
    ? window.__KANSO_SUPABASE__
    : {};

export const SUPABASE_URL = String(
  runtime.url || DEFAULT_SUPABASE_URL,
).replace(/\/+$/, "");

// Pega aquí localmente la Publishable Key del proyecto (anon/publishable).
// No uses service_role, sb_secret ni la contraseña de PostgreSQL.
// Este archivo es parte del frontend: la protección real la aplica RLS.
// También puedes inyectarla con window.__KANSO_SUPABASE__.anonKey.
const LOCAL_SUPABASE_ANON_KEY = "sb_publishable_-YifEpoEelnPiak4gWNFpA_Pe5yW6HJ";

export const SUPABASE_ANON_KEY = String(
  runtime.anonKey || LOCAL_SUPABASE_ANON_KEY,
);

export function supabaseConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}
