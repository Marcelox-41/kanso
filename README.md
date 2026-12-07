# Kanso 0.5 — Etapa B: cuenta, workspace personal y RLS

Kanban moderno que funciona **sin internet**. La app vive en el navegador, guarda
todo en IndexedDB y puede instalarse como PWA. La Etapa B añade Supabase Auth,
perfiles, workspace personal y RLS sin activar todavía push/pull ni colaboración.

Kanso sigue funcionando en **modo local anónimo** si Supabase no está configurado
o si no hay sesión. La cuenta local anónima no se borra ni se sube
automáticamente.

La Etapa A dejó la base local para cuentas, workspaces, sincronización futura,
borrado lógico y aislamiento entre cuentas.

![Tablero de Kanso](docs/board.png)

Este MVP está construido desde cero, sin dependencias de runtime. Node.js se usa para servir la app, ejecutar las pruebas y generar el paquete estático de publicación.
La referencia visual es un tablero moderno con rail lateral, sidebar de proyectos,
columnas, tarjetas ricas y drawer de detalle.

## Requisitos

- **Node.js 20 o superior**. La versión usada para validar esta entrega es **Node.js 24.21.0**.
- npm (incluido con Node.js).
- Chrome, Edge o Chromium para los tests E2E. Firefox puede usarse para la app, pero el E2E está preparado para Chromium/Edge.

La app no tiene dependencias de producción. `npm install` deja el proyecto listo y genera el lockfile si corresponde.

## Instalación

```bash
cd kanso-app
npm install
```

## Ejecución local

```bash
npm start
```

También puedes usar:

```bash
node server.js
```

Abre `http://127.0.0.1:4173` en Chrome, Edge o Firefox.

También puedes usar cualquier servidor estático; hace falta HTTP(S) para el
service worker y para que los módulos ES funcionen con normalidad. El archivo
`index.html` abierto con `file://` puede funcionar en algunos navegadores, pero
la instalación como PWA y el modo offline completo requieren `localhost` o HTTPS.

| Tablero (ES) | Tablero (EN) | Detalle de tarjeta |
|---|---|---|
| ![Tablero](docs/board.png) | ![Board EN](docs/board-en.png) | ![Drawer](docs/drawer.png) |

| Miembros (ES) | Miembros (EN) |
|---|---|
| ![Miembros](docs/members.png) | ![Members EN](docs/members-en.png) |

## Configurar Supabase

1. Crea un proyecto Supabase.
2. Configura [`js/config.js`](js/config.js) con la URL del proyecto y la
   **publishable/anon key**. Puedes editar `LOCAL_SUPABASE_ANON_KEY` o inyectar
   `window.__KANSO_SUPABASE__ = { url, anonKey }` antes de cargar la app.
   **Nunca uses `service_role`, `sb_secret` ni la contraseña de PostgreSQL en el cliente.**
3. Ejecuta en orden las migraciones de [`supabase/migrations/`](supabase/migrations/).
4. Activa el proveedor Email en Auth y configura las URLs de redirección.
5. Para pruebas locales puedes desactivar la confirmación de email; para
   producción, mantenla activa.

Las instrucciones completas están en [`supabase/README.md`](supabase/README.md)
y [`docs/STAGE-B.md`](docs/STAGE-B.md).

## Compilar para publicación

```bash
npm run build
```

El comando genera `dist/` con solo los archivos de producción:

- `index.html`
- `styles.css`
- `manifest.webmanifest`
- `sw.js`
- `assets/`
- `js/` de producción

`dist/` no incluye `tests/`, `backups/`, `docs/`, `supabase/`, `scripts/` ni
`js/seed.js`. Es un artefacto generado y está excluido de Git mediante
`.gitignore`; se debe reconstruir después de cada clon.

### Cloudflare Pages (fase futura)

Cuando se configure el despliegue:

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Root directory:** `kanso-app` (o la raíz del repositorio, si el proyecto se
  sube como repositorio independiente).

No se configuró ni ejecutó ningún despliegue en esta fase.

## Qué incluye

- **Tablero y vista tabla** para el mismo conjunto de tarjetas.
- **CRUD completo**: tableros, columnas, tarjetas, subtareas y comentarios.
- **Drag & drop** de tarjetas entre columnas y dentro de una columna.
- **Drawer de tarjeta** con título, descripción, estado, prioridad, fecha límite,
  responsables, etiquetas, checklist, progreso y comentarios.
- **Miembros del espacio**: añadir personas con nombre y color, editarlas,
  asignarlas a tarjetas, ver cuántas tienen asignadas y eliminarlas. Al eliminar
  un miembro, sus asignaciones se limpian automáticamente.
- **Editor de etiquetas**: crear, renombrar, recolorear y eliminar etiquetas.
  Al eliminar una etiqueta, se quita de todas las tarjetas.
- **Esquema versionado**: `schemaVersion: 4`, migración automática desde v1/v2/v3
  y backup `pre-migration-v3` obligatorio antes de tocar datos antiguos. Si el
  backup falla, Kanso no migra y ofrece reintentar.
- **Preparado para workspaces**: `workspaces[]`, `activeWorkspaceId` y
  `workspaceId` en tableros, columnas, tarjetas, miembros y etiquetas.
- **Aislamiento de workspace**: selector en la barra lateral y en Ajustes;
  tableros, miembros, etiquetas, búsqueda, tabla, filtros y acciones del store
  respetan el workspace activo.
- **Estado inicial vacío**: una cuenta nueva arranca con un workspace vacío, sin
  tableros, tarjetas, miembros ni etiquetas de demostración.
- **Seed solo para tests**: `js/seed.js` es un fixture de pruebas; no se importa
  desde el flujo de producción y no se incluye en `dist/`.
- **Colecciones vacías respetadas**: borrar todas las etiquetas o miembros no
  reinyecta datos del seed.
- **Outbox y cierre**: el guardado espera la cola de Outbox en `pagehide` y
  `visibilitychange`, y además se sincroniza durante la interacción normal.
- **Borrado lógico**: las bajas dejan `deletedAt` + `tombstones`, no desaparecen
  sin rastro. Deshacer y rehacer siguen funcionando.
- **Outbox v2**: `opId`, `workspaceId`, `clientId`, `baseVersion`, `createdAt` y
  `deletedAt`; los registros v1 se migran automáticamente.
- **Aislamiento local por cuenta**: cada cuenta usa su propia base IndexedDB y
  claves de `localStorage`; `anonymous` conserva los datos históricos.
- **Recuperación de migraciones**: si guardar falla a mitad de una migración, el
  estado original permanece y el siguiente arranque reintenta.
- **Errores de guardado visibles**: banner con acción “Reintentar” cuando
  IndexedDB/localStorage falla.
- **Supabase Auth opcional**: registro, login, logout y recuperación de sesión
  con email/contraseña. Sin Supabase configurado, la app queda en modo local.
- **Perfil y workspace personal**: trigger SQL crea `profiles`, `workspaces` y
  `workspace_members` al registrarse; la app muestra el contexto cloud.
- **Aislamiento por cuenta**: cada usuario abre su propia base IndexedDB; logout
  vuelve a `anonymous` sin borrar los datos de la cuenta. Nunca se mezclan.
- **RLS en todas las tablas expuestas**: policies para A/B/anónimo, sin
  `service_role` en el cliente; el SQL vive en `supabase/migrations/`.
- **Sin subida automática**: los tableros locales no se envían a Supabase en
  esta etapa. La migración voluntaria será posterior.
- **Base de sincronización local**: `sync.js` detecta cambios por entidad y los
  encola en un `outbox` de IndexedDB, con `deviceId` y contador de cambios
  pendientes. Push/pull queda para la Etapa C.
- **Filtros** por texto, etiqueta y persona; búsqueda global.
- **Command palette** con `Ctrl/Cmd + K`.
- **Atajos**: `N` nueva tarjeta, `B` nuevo tablero, `1/2` vistas, `F` buscar,
  `Ctrl+Z` deshacer, `Ctrl+Shift+Z` rehacer, `Ctrl+Enter` guardar tarjeta, `?` ayuda.
- **Interfaz bilingüe Español/English**, con selector en Ajustes y botón rápido
  `ES/EN` en la barra lateral. La elección se guarda y sobrevive a recargas.
  El contenido del usuario (tableros, tarjetas, etiquetas y comentarios) no se
  traduce: solo la interfaz.
- **Tema claro/oscuro** persistido.
- **Persistencia local** en IndexedDB, con espejo de emergencia en `localStorage`,
  backups automáticos cada 30 minutos y backups manuales.
- **Exportar / importar JSON** con confirmación y backup previo.
- **PWA**: manifest, icono y service worker para abrir sin red.

## Dónde están los datos

- IndexedDB: base `kanso-db` para la cuenta anónima y `kanso-db-<accountId>`
  para cada cuenta local. Stores: `state`, `backups` (hasta 24 copias) y
  `outbox`.
- `localStorage`: claves `kanso:emergency:v1` y `kanso:state:v1` para la cuenta
  anónima; las cuentas usan el sufijo `:<accountId>`.
- Exportación manual: `kanso-backup-YYYY-MM-DD.json`.
- El registro de cuentas locales vive en `kanso:accounts:v1`; `anonymous` no se
  puede eliminar y conserva los datos anteriores.

No hay sincronización entre dispositivos todavía. La Etapa A deja el outbox y
los tombstones listos; la Etapa B conectará Supabase y la Etapa C hará el
push/pull real.

## Estructura

```
kanso-app/
├── .gitignore
├── index.html
├── styles.css
├── server.js
├── package.json
├── manifest.webmanifest
├── sw.js
├── assets/icon.svg
├── backups/          # copias internas antiguas; excluidas de Git
├── docs/             # capturas, STAGE-A/B, auditoría y SQL preliminar
├── scripts/          # lint y build sin bundler
├── supabase/         # migraciones SQL versionadas + instrucciones
├── tests/            # unitarios, E2E local, auth E2E y RLS real
└── js/
    ├── accounts.js   # registro de cuentas locales aisladas
    ├── app.js        # render, eventos, drawer, palette, drag & drop
    ├── auth.js        # Supabase Auth/PostgREST sin service_role
    ├── backup.js      # respaldo verificable de todas las cuentas
    ├── config.js      # URL + anon key pública
    ├── db.js         # IndexedDB por cuenta + backups + outbox + fallback
    ├── i18n.js       # Español/English, traducción de interfaz y fechas
    ├── icons.js      # iconos SVG inline
    ├── initial-state.js # estado vacío de una cuenta nueva
    ├── schema.js     # normalización, migraciones y versión de esquema
    ├── seed.js       # fixture de demo solo para tests (no producción)
    ├── store.js      # estado, acciones, autosave, undo/redo
    ├── sync.js       # outbox local, diff por entidad y estado de sync
    └── utils.js      # fechas, escape, progreso, descargas
```

## Etapas A y B

- Etapa A: [`docs/STAGE-A.md`](docs/STAGE-A.md), auditoría en
  [`docs/AUDIT-STAGE-A.md`](docs/AUDIT-STAGE-A.md).
- Etapa B: [`docs/STAGE-B.md`](docs/STAGE-B.md) e instrucciones Supabase en
  [`supabase/README.md`](supabase/README.md).
- SQL futuro/referencia: [`docs/supabase-schema.sql`](docs/supabase-schema.sql).

Las migraciones de Etapa B **no se han ejecutado** contra un proyecto real
todavía; requieren URL y anon key.

## Tests

```bash
# Unitarios: esquema, store, sync, cuentas, i18n, backups y utilidades
npm test

# E2E: estado vacío, tablero, tarjeta, miembro, idioma, offline,
# persistencia y aislamiento entre dos cuentas.
npm run test:e2e

# E2E de autenticación contra un Supabase falso local: registro, login,
# logout, aislamiento A/B y recuperación de sesión.
node tests/auth-e2e.mjs

# Lint de sintaxis JavaScript.
npm run lint

# RLS real contra un proyecto Supabase desechable (requiere credenciales):
# SUPABASE_URL=... SUPABASE_ANON_KEY=... node tests/supabase-rls.mjs
```

El E2E usa un puerto libre y un `--user-data-dir` temporal; no toca tus datos.
No ejecutes `tests/supabase-rls.mjs` contra el proyecto de producción.

## Limitaciones de este MVP

- Es una app **web/PWA**, no un binario de escritorio. Para Tauri/Electron hay que
  envolverla o recompilar el shell; no se incluye toolchain aquí.
- **No hay push/pull todavía.** La cuenta activa y el workspace personal viven
  en Supabase, pero los tableros locales no se sincronizan ni se suben solos.
- **No hay equipos ni invitaciones.** `workspace_members` existe y tiene RLS,
  pero la UI de equipo es posterior.
- **Auth sin OAuth.** La Etapa B implementa email/contraseña; Google/magic link
  puede añadirse después.
- **RLS real requiere un proyecto Supabase configurado.** El test
  `tests/supabase-rls.mjs` se ejecuta contra un proyecto desechable.
- Los tombstones y el outbox crecen con los cambios. La compactación/ack del
  servidor se implementará en la Etapa C.
- El aislamiento de workspace es local; la UI de equipos remotos es Etapa D.
- Los adjuntos de archivos no se almacenan; solo se cubren descripción, checklist
  y comentarios.
- La vista calendario/Gantt no está implementada.
- El diseño está optimizado para escritorio; en móvil el tablero se desplaza en
  horizontal y el drawer ocupa la pantalla completa.

## Próximos pasos sugeridos

1. Etapa C: push/pull, merge y conflictos sobre el outbox v2.
2. Etapa D: equipos, invitaciones y permisos por tablero.
3. Realtime, comentarios y notificaciones.
4. Archivo/CSV y métricas de flujo.
5. Adjuntos y Tauri.
