# Etapa A — Informe de implementación

**Versión:** Kanso 0.4.1  
**Fecha:** 2026-12-06  
**Estado:** implementada localmente; Supabase no conectado. Incluye las
correcciones de los bloqueantes de la auditoría post Etapa A.

## 1. Objetivo

Preparar la arquitectura local para cuentas, múltiples workspaces y sincronización
futura con Supabase, manteniendo IndexedDB como persistencia principal y sin
romper el funcionamiento offline ni las funcionalidades existentes.

## 2. Qué se implementó

### 2.1 Esquema v4

- `schemaVersion: 4`.
- Migración automática v1/v2/v3 → v4.
- `workspaces[]` + `activeWorkspaceId` + `workspace` activo.
- `workspaceId` en tableros, columnas, tarjetas, miembros y etiquetas.
- `version` numérica en entidades sincronizables.
- `tombstones[]` para bajas lógicas.
- `account { id, label }`.
- `deletedAt` en entidades normalizadas.
- `order` fraccional conservado.

La migración es idempotente: normalizar dos veces produce el mismo estado.

### 2.2 Borrado lógico

Las acciones de borrado ya no eliminan sin rastro:

- `deleteCard`: mueve la tarjeta a `tombstones` y la quita del tablero.
- `deleteColumn`: tombstones de la columna y sus tarjetas.
- `deleteBoard`: tombstones del tablero, columnas y tarjetas.
- `deleteMember`: tombstone y limpieza de asignaciones.
- `deleteTag`: tombstone y limpieza en tarjetas.

Cada tombstone guarda:

```json
{
  "entityType": "card",
  "id": "card_x",
  "workspaceId": "ws_local",
  "parentId": "col_x",
  "deletedAt": "2026-12-06T...",
  "version": 0
}
```

Undo/redo siguen funcionando porque trabajan sobre snapshots completos del
estado, incluidos los tombstones.

### 2.3 Outbox v2

Cada operación encolada incluye:

- `opId`
- `outboxVersion: 2`
- `workspaceId`
- `clientId` (device ID)
- `entityType` / `entityId`
- `action` (`upsert`/`delete`)
- `data`
- `baseVersion`
- `deletedAt`
- `createdAt`
- `schemaVersion`
- `accountId`

Los registros v1 existentes se migran automáticamente al cargar el motor de sync.
La clave del outbox sigue siendo `tipo:id`, por lo que los reintentos son
idempotentes y los cambios de una misma entidad se coalescen.

### 2.4 Aislamiento por cuenta

- `db.js` acepta `accountId` en todas las operaciones.
- La cuenta `anonymous` conserva la base histórica `kanso-db` y las claves
  `kanso:state:v1`, `kanso:emergency:v1`, `kanso:outbox:v1`.
- Las cuentas nuevas usan `kanso-db-<accountId>` y claves con sufijo
  `:<accountId>`.
- `accounts.js` mantiene el registro `kanso:accounts:v1`, la cuenta activa
  `kanso:active-account:v1` y la persistencia por cuenta.
- `createStore({ accountId })` abre la persistencia correspondiente.
- No se ha añadido UI de login: la app sigue arrancando como `anonymous`.

### 2.5 Recuperación ante interrupción

Antes de migrar se crea un backup `pre-migration-v3` (o la versión detectada).
Si el guardado falla, el registro original permanece en IndexedDB; el siguiente
arranque repite la migración. La normalización es idempotente.

## 3. Archivos

### Nuevos

- `js/accounts.js`
- `tests/accounts.test.mjs`
- `docs/STAGE-A.md`
- `docs/supabase-schema.sql`

### Modificados

- `js/schema.js` — esquema v4, normalización, workspaceId, versiones,
  tombstones, workspaces y cuenta.
- `js/db.js` — bases/claves por cuenta, outbox account-aware,
  `createAccountPersistence`.
- `js/store.js` — cuenta, tombstones, versiones, workspaceId, timestamps.
- `js/sync.js` — outbox v2, migración de registros v1, metadata de conflicto.
- `js/seed.js` — seed v4 con workspace/cuenta/tombstones.
- `js/app.js` — versión visible 0.4; sin cambios funcionales de UI.
- `js/i18n.js` — texto de versión.
- `sw.js` — caché `kanso-v27`, incluye `accounts.js`.
- `package.json` — versión `0.4.1`.
- `README.md` — documentación de Etapa A.
- `tests/schema.test.mjs`, `tests/store.test.mjs`, `tests/sync.test.mjs`,
  `tests/e2e.mjs`.

## 4. Validaciones

### 4.1 Migración v3 → v4

- Prueba unitaria con estado v3 real.
- Prueba en navegador real insertando un estado v3 en IndexedDB y recargando:
  - tablero conservado,
  - `schemaVersion: 4`,
  - `workspaceId` en tablero/columna/tarjeta,
  - backup `pre-migration-v3`,
  - outbox v1 migrado a v2.

### 4.2 Interrupción de migración

Test con `saveState` fallando la primera vez:

- el estado original sigue en el almacenamiento,
- la app funciona en memoria con v4,
- el siguiente arranque migra y guarda,
- existe el backup previo.

### 4.3 Borrado lógico y undo

- Tests de tarjeta, tablero en cascada y miembro.
- E2E manual: borrar tarjeta, ver tombstone y outbox `delete`, `Ctrl+Z`,
  comprobar restauración y desaparición del tombstone.

### 4.4 Outbox idempotente y conflictos

- Reintentar el mismo registro no duplica la clave.
- Dos stores/dispositivos editan la misma tarjeta: mismo `baseVersion`,
  `clientId` y `opId` distintos, lo que permite detectar el conflicto.

### 4.5 Exportación, backup y restauración

- Exportación/importación JSON conserva tombstones y cuenta.
- `backupState` + `listBackups` + `restoreBackup` por cuenta probados en E2E.

### 4.6 Aislamiento de cuentas

- Test del registro de cuentas y nombres de base.
- E2E real: guardar estados distintos en `acct_e2e_a` y `acct_e2e_b`,
  leerlos y comprobar que no se mezclan.

### 4.7 Offline

- Carga con service worker v27.
- Servidor detenido.
- Recarga offline con 9 tarjetas y 3 columnas.

### 4.8 Resultado automatizado

- **41/41 tests unitarios**.
- **E2E PASS**: tablero, tarjeta, idioma, miembro, persistencia y aislamiento.
- Migración real v3→v4 probada en navegador con IndexedDB.
- Offline probado con servidor detenido.

## 5. Riesgos pendientes

1. **Tombstones/outbox crecen sin compactación.** Se resolverá con ack del
   servidor y política de retención en Etapa C.
2. **No hay merge real todavía.** La Etapa A solo prepara metadata de conflicto;
   la resolución LWW llega con el backend.
3. **La UI sigue siendo de un workspace.** `workspaceId`/`workspaces[]` están
   listos, pero el selector es Etapa D.
4. **Riesgo de RLS.** El SQL es preliminar; debe probarse con usuarios A/B antes
   de producción.
5. **Sesión/offline.** La autenticación y el refresco offline son Etapa B/C.
6. **Migración de datos anónimos a cuenta.** Existe la base aislada, pero el flujo
   “subir mis tableros” se implementa en Etapa C.
7. **Rendimiento de snapshots de undo/redo.** Con miles de tarjetas habrá que
   mover a un historial por operaciones en Etapa C/D.

## 6. Cómo probar

```bash
cd kanso-app
node server.js
# abrir http://127.0.0.1:4173
```

Pruebas:

```bash
node --test tests/*.test.mjs
node tests/e2e.mjs
```

Prueba manual de borrado lógico:

1. Abrir una tarjeta y eliminarla.
2. Comprobar que desaparece del tablero.
3. `Ctrl+Z`: debe volver y el contador de cambios pendientes debe actualizarse.
4. En Ajustes → Sincronización se ve la cola local.

Prueba de migración:

1. Exportar un backup JSON.
2. Importarlo.
3. Recargar y comprobar que el estado sigue en v4 y que se creó un backup
   `before-import`/`pre-migration` según corresponda.

## 7. SQL preliminar

Ver [`supabase-schema.sql`](supabase-schema.sql). No se ha ejecutado ni conectado.
Incluye tablas, enums, `change_log`, helpers RLS, políticas y RPC preliminares
`pull_changes` / `apply_changes`.

## 8. Cierre

No se declara Etapa B iniciada. La Etapa A queda pendiente de tu revisión y
aprobación expresa. No se ha conectado Supabase, no se ha añadido telemetría y
no se han usado servicios externos.
