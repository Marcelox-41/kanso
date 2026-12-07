# Kanso 0.5 — Informe de Etapa B

**Fecha:** 2026-12-06  
**Alcance:** Supabase Auth, perfiles, workspace personal, membresías y RLS.  
**Fuera de alcance:** push/pull, Realtime, sync automática, equipos e
invitaciones, resolución de conflictos.

## 1. Resultado

Se implementó la Etapa B manteniendo IndexedDB como persistencia local principal.

| Elemento | Estado |
|---|---|
| Supabase configurable | ✅ |
| Migraciones SQL versionadas | ✅ |
| `profiles` | ✅ |
| `workspaces` | ✅ |
| `workspace_members` | ✅ |
| Workspace personal al registrarse | ✅ trigger SQL |
| Registro / login / logout | ✅ |
| Recuperación de sesión | ✅ |
| Cuenta activa conectada a IndexedDB | ✅ |
| RLS en tablas expuestas | ✅ |
| Pruebas A/B/anónimo reales | ⏳ requieren proyecto Supabase |
| Push/pull | ⛔ fuera de alcance |

## 2. Arquitectura de autenticación

La app no usa `supabase-js` ni un bundler. Implementa un cliente REST mínimo en
[`js/auth.js`](../js/auth.js):

- `POST /auth/v1/signup`
- `POST /auth/v1/token?grant_type=password`
- `POST /auth/v1/token?grant_type=refresh_token`
- `POST /auth/v1/logout`
- `GET /rest/v1/profiles`
- `GET /rest/v1/workspaces`

Ventajas:

- Sin dependencia externa ni build.
- Funciona con el service worker actual.
- Solo usa `apikey` (anon/publishable) y `Authorization: Bearer`.
- No hay ninguna ruta que use `service_role`.

La configuración vive en [`js/config.js`](../js/config.js) o en
`window.__KANSO_SUPABASE__`.

## 3. Cuenta local y cuenta cloud

La identidad local es el `user.id` de Supabase:

- `anonymous` sigue usando `kanso-db`.
- Un usuario autenticado usa `kanso-db-<user.id>`.
- Al iniciar sesión se registra la cuenta local y se activa su base.
- Al cerrar sesión se vuelve a `anonymous`, sin borrar la base del usuario.
- Si hay una sesión guardada, se recupera al arrancar.
- Si no hay sesión y la cuenta activa era de un usuario, se vuelve a anónimo.
- Si hay sesión de A pero la cuenta activa es B, se activa A antes de abrir
  IndexedDB; no se mezclan.

**Los tableros no se suben automáticamente.** La Etapa B solo lee el perfil y
los workspaces del servidor; no hay push/pull.

## 4. SQL y RLS

Migraciones:

- [`supabase/migrations/0001_profiles_workspaces.sql`](../supabase/migrations/0001_profiles_workspaces.sql)
- [`supabase/migrations/0002_rls.sql`](../supabase/migrations/0002_rls.sql)

### Trigger de alta

`handle_new_user()` crea en una sola transacción:

1. `profiles`.
2. `workspaces` personal.
3. `workspace_members` con rol `owner`.

### RLS

- `profiles`: cada usuario solo ve/edita su perfil.
- `workspaces`: solo miembros activos; inserta el owner; administra owner/admin.
- `workspace_members`: solo miembros del workspace; escritura owner/admin.
- Helpers `security definer` con `search_path` fijo:
  - `is_workspace_member`
  - `workspace_role_for`
  - `can_admin_workspace`
- `anon` no tiene privilegios sobre las tablas privadas.
- `authenticated` recibe solo los grants necesarios.

No se usa `service_role` en el cliente.

## 5. Pruebas ejecutadas

| Prueba | Resultado |
|---|---|
| Unitarios totales | **48/48** |
| E2E local existente | **PASS** |
| Auth E2E con Supabase falso | **PASS** |
| Registro de cuenta | PASS |
| Login | PASS |
| Logout | PASS |
| Recuperación de sesión | PASS |
| Aislamiento A/B local | PASS |
| Anónimo tras logout | PASS |
| Migraciones SQL reales | ⏳ requieren Supabase |
| RLS A/B/anónimo real | ⏳ requieren Supabase |

`tests/auth-e2e.mjs` levanta un Supabase falso local y prueba el flujo completo
de UI. No sustituye una prueba RLS real.

El test real está en [`tests/supabase-rls.mjs`](../tests/supabase-rls.mjs):

```powershell
$env:SUPABASE_URL="https://..."
$env:SUPABASE_ANON_KEY="..."
node tests/supabase-rls.mjs
```

Sin esas variables responde `SKIP RLS`. No se ejecutó contra un proyecto real
porque no se proporcionaron credenciales.

## 6. Riesgos y pendientes

### Bloqueantes para declarar RLS probada

1. **No hay proyecto Supabase configurado.** Las migraciones y políticas están
   escritas, pero no se ejecutaron contra PostgreSQL real.
2. **No se ejecutó `tests/supabase-rls.mjs`.** Hace falta URL + anon key de un
   proyecto desechable.

### Altos

3. **Tokens en localStorage.** Es el patrón habitual de Supabase, pero implica
   riesgo XSS. La app no inserta HTML de usuario sin escapar.
4. **Sin recuperación de contraseña** ni OAuth todavía.
5. **Confirmación de email:** el flujo de registro muestra el mensaje, pero no
   configura `emailRedirectTo` al dominio de producción.
6. **La sesión offline se conserva cacheada** para no bloquear IndexedDB; las
   llamadas cloud fallan y la UI muestra error.

### Medios

7. **Sin push/pull:** los tableros siguen solo en local.
8. **Sin equipos/invitaciones:** `workspace_members` está listo, la UI no.
9. **Sin borrado de cuenta** ni exportación cloud.
10. **Sin rate limiting propio**; se depende de Supabase.
11. **No hay tests de RLS en CI** porque requiere proyecto o Supabase local.

## 7. Configuración y despliegue

Ver [`supabase/README.md`](../supabase/README.md).

Resumen:

1. Crear proyecto Supabase.
2. Configurar `js/config.js` con URL y anon key.
3. Aplicar migraciones en orden.
4. Activar Email Auth.
5. Publicar la PWA con HTTPS.
6. Configurar Site URL / Redirect URLs.
7. Ejecutar RLS A/B/anónimo en un proyecto desechable.

## 8. Cierre

La Etapa B queda implementada a nivel de código y probada con un Supabase falso
para los flujos de Auth. **No se declara cerrada hasta ejecutar las migraciones
y RLS reales contra un proyecto Supabase y aprobar A/B/anónimo.**

No se inicia la Etapa C. No hay push/pull ni sincronización automática.
