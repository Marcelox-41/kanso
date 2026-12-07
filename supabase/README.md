# Supabase — Etapa B de Kanso

Esta carpeta contiene las migraciones versionadas de perfiles, workspaces y
membresías. **No se ha conectado ningún proyecto desde el cliente** durante el
desarrollo: la app funciona en modo local hasta que configures Supabase.

## 1. Crear el proyecto

1. Crea un proyecto en [Supabase](https://supabase.com/).
2. Copia:
   - **Project URL**.
   - **anon/publishable key**.
3. **No copies la `service_role` key al cliente.** No se usa en Kanso.

## 2. Configurar Kanso

Edita [`../js/config.js`](../js/config.js):

```js
export const SUPABASE_URL = "https://tu-proyecto.supabase.co";
export const SUPABASE_ANON_KEY = "tu-anon-key";
```

También puedes inyectarlo antes de cargar la app:

```html
<script>
  window.__KANSO_SUPABASE__ = {
    url: "https://tu-proyecto.supabase.co",
    anonKey: "tu-anon-key",
  };
</script>
```

## 3. Aplicar migraciones

Con Supabase CLI:

```bash
supabase link --project-ref <tu-project-ref>
supabase db push
```

O pega en el SQL Editor, en orden:

1. [`migrations/0001_profiles_workspaces.sql`](migrations/0001_profiles_workspaces.sql)
2. [`migrations/0002_rls.sql`](migrations/0002_rls.sql)

La migración 0001 crea el trigger `on_auth_user_created`: al registrarse un
usuario se crean su perfil, su workspace personal y su membresía `owner`.

## 4. Auth

En **Authentication → Providers**:

- Activa **Email**.
- Para desarrollo puedes desactivar **Confirm email**.
- En producción, mantén la confirmación y configura **Site URL** y
  **Redirect URLs** con el dominio de Kanso.

La app implementa registro, login, logout y refresh de sesión por REST. No usa
OAuth todavía.

## 5. Probar RLS A/B/anónimo

Con un proyecto **desechable** y confirmación de email desactivada:

```powershell
$env:SUPABASE_URL="https://tu-proyecto.supabase.co"
$env:SUPABASE_ANON_KEY="tu-anon-key"
node tests/supabase-rls.mjs
```

El script crea dos usuarios, comprueba que:

- A ve su perfil y workspace.
- B no ve el perfil de A.
- B no ve el workspace ni los miembros de A.
- El acceso anónimo no ve perfiles ni workspaces.

No usa `service_role`.

## 6. Desplegar la PWA

- Publica `kanso-app/` en Cloudflare Pages, Vercel o Netlify.
- Configura HTTPS.
- Añade el dominio a las **Redirect URLs** de Supabase.
- El service worker cachea la app y `js/config.js`; la anon key es pública.
- No hay push/pull todavía: los tableros siguen en IndexedDB.

## 7. Seguridad

- RLS activo en `profiles`, `workspaces` y `workspace_members`.
- El rol `anon` no tiene privilegios sobre las tablas privadas.
- Las políticas usan `auth.uid()` y helpers `security definer` con
  `search_path` fijo.
- No hay `service_role` en `js/`.
- Las operaciones de escritura de datos de tablero llegarán en la Etapa C y
  pasarán por RPC/RLS, no por confianza visual.
