# Auditoría técnica independiente — Kanso Etapa A

**Versión auditada:** 0.4.0 original / 0.4.1 con correcciones  
**Fecha:** 2026-12-06  
**Alcance:** persistencia, aislamiento, migraciones, tombstones, undo/redo,
Outbox v2, pruebas de integración y offline.  
**Fuera de alcance:** Supabase, autenticación online y Etapa B.

## Veredicto

**NO APROBADA TODAVÍA.**

La base de Etapa A es sólida y las pruebas automatizadas pasan, pero la
auditoría encontró **tres problemas de integridad/aislamiento** que impiden
declararla cerrada:

1. Las etiquetas borradas reaparecen al recargar si el usuario borra todas.
2. La UI no aísla por workspace: muestra tableros, miembros y etiquetas de
   otros workspaces presentes en el estado.
3. Si el backup previo a una migración falla, la migración continúa y guarda
   v4 igualmente, pudiendo sobrescribir el estado original sin respaldo.

Además hay riesgos altos en la persistencia del Outbox al cerrar la pestaña,
en la normalización de estados v4 y en el cambio real de cuenta.

No se modificó el código de producción durante esta auditoría. Las correcciones
propuestas requieren autorización.

---

## Actualización 0.4.1 — Correcciones aplicadas

Esta sección registra el estado posterior a la autorización de corrección de
bloqueantes. El informe original se conserva como evidencia histórica.

| Hallazgo | Estado 0.4.1 | Evidencia |
|---|---|---|
| C-01 aislamiento de workspaces | **Corregido** | Filtro en `store.getViewState`, guards en acciones, selector de workspace y test de dos workspaces |
| C-02 backup obligatorio | **Corregido** | `store.init` aborta si `backupState` no devuelve `true`; test de backup fallido conserva v3 |
| C-03 colecciones vacías | **Corregido** | `tags: []`, `members: []`, `boards: []` se conservan; test de borrar todas las etiquetas y recargar |
| A-02 persistencia del Outbox | **Mitigado** | `store.flush()` + `syncEngine.flush()` en cierre/visibilidad y flush durante la interacción; test de outbox lento. Sigue sin ser una transacción única estado+Outbox |
| A-01 backup de reparaciones v4 | Pendiente | No autorizado en este bloque |
| A-03 cambio de cuenta en la app | Pendiente | Sigue siendo infraestructura hasta Etapa B |
| A-05 multi-pestaña | Pendiente | Sin lock/merge todavía |

**Estado de la auditoría:** los tres bloqueantes están corregidos, pero la
Etapa A **no se declara aprobada** hasta repetir la auditoría y validar la
regresión completa.

---

## 1. Persistencia y aislamiento

### Lo que funciona

- `kanso-db` (anónimo) y `kanso-db-<accountId>` son bases distintas.
- Las claves `localStorage` de cuenta llevan sufijo `:<accountId>`.
- E2E real: guardar/leer/backup/restore en `acct_e2e_a` y `acct_e2e_b` no mezcla
  datos y conserva `anonymous`.
- `anonymous` mantiene la base histórica y no se migra automáticamente.
- `clearAllData(accountId)` borra la base y claves de esa cuenta, no las de otra.

### Hallazgo C-01 — La UI no aísla workspaces (crítico)

**Evidencia:**

- `js/schema.js:156-187` crea `workspaces[]` y `activeWorkspaceId`.
- `js/app.js:57` crea el store sin workspace activo.
- `js/app.js:337` renderiza **todos** los `state.boards`.
- No hay referencias a `activeWorkspaceId` ni `workspaceId` en `js/app.js`.
- Prueba en navegador con dos workspaces:

```json
{
  "title": "Board A",
  "projects": ["Board A", "Board B"],
  "tags": ["Tag A", "Tag B"],
  "members": 2
}
```

**Impacto:** un estado con dos workspaces muestra y permite operar sobre
tableros, miembros y etiquetas de ambos. Es una fuga entre espacios y bloquea
cualquier colaboración multiusuario. Stage A dice “un solo workspace”, pero el
modelo ya acepta varios y no los contiene.

**Corrección requerida:** filtrar por `activeWorkspaceId` en:
- sidebar y command palette,
- `getActiveBoard`, `selectBoard`, búsqueda y tabla,
- miembros, etiquetas, filtros y asignaciones,
- migración/importación: rechazar o aislar boards con `workspaceId` ajeno.

### Hallazgo A-03 — El cambio de cuenta no está conectado a la app (alto)

**Evidencia:**

- `js/app.js:57` siempre ejecuta `createStore()` → `anonymous`.
- `js/accounts.js` implementa `createLocalAccount`, `setActiveAccountId` y
  `getActiveAccountId`, pero la app no los usa.
- Prueba en navegador: se creó `acct_...`, se guardó “Board B” y se activó;
  tras recargar, la app seguía mostrando “Marketing site” y el estado anónimo.

**Impacto:** el aislamiento existe a nivel de almacenamiento, pero no hay forma
de cambiar de cuenta en la aplicación. Stage A prepara la infraestructura, pero
el flujo de cuenta no está completo.

**Corrección requerida:** en Etapa B, al autenticar, abrir
`createStore({ accountId })` y `createSyncEngine({ store, accountId })`; añadir
un flujo explícito de cambio de cuenta y drenar/aislar pendientes.

### Hallazgo M-01 — ID de cuenta inválido cae en `anonymous` (medio)

`js/db.js:18-20` convierte cualquier `accountId` inválido a `anonymous`. Un error
de integración o un ID corrupto podría escribir datos en la cuenta anónima.
**Corrección:** rechazar IDs inválidos de forma explícita o lanzar error; no
redirigir silenciosamente.

### Hallazgo M-02 — Registro de cuentas best-effort (medio)

`js/accounts.js:68` ignora el resultado de `writeAccounts`. Si localStorage está
lleno o bloqueado, se devuelve una cuenta que no quedó registrada.
**Corrección:** devolver `null`/error y no activar la cuenta.

---

## 2. Integridad de datos y migraciones

### Lo que funciona

- Migración real v3→v4 en navegador: tablero y tarjeta conservados.
- Backup `pre-migration-v3` verificado en IndexedDB.
- Migración v1/v2/v3 normalizada e idempotente en tests.
- Interrupción de guardado: el estado original permaneció y el siguiente
  arranque reintentó.
- `workspaceId`, versiones y tombstones se añaden correctamente.

### Hallazgo C-02 — El fallo de backup no detiene la migración (crítico)

`js/store.js:149-155`:

```js
if (loaded && fromVersion < SCHEMA_VERSION) {
  await backup(loaded, `pre-migration-v${fromVersion}`).catch(() => {});
}
state = stampAccount(migrateState(loaded || createSeedState()));
const ok = await save(state);
```

`backup` devuelve `false` si falla; `.catch()` solo captura rechazos. La
migración continúa y guarda v4. Evidencia con backup que devuelve `false`:

```json
{
  "attempts": ["pre-migration-v3", "session-start"],
  "schemaStored": 4,
  "stateSchema": 4,
  "saved": 1
}
```

**Impacto:** se puede sobrescribir el estado v3 sin backup verificable. Viola la
regla de “backup verificable antes de cualquier migración”.

**Corrección:** exigir `backup === true`; si falla, no guardar la migración,
mantener el estado original, mostrar error y reintentar. Añadir test que
inspeccione que el almacenamiento sigue en v3 tras el fallo.

### Hallazgo C-03 — Etiquetas borradas reaparecen (crítico)

`js/schema.js:231-232`:

```js
const tagSource =
  Array.isArray(state.tags) && state.tags.length > 0 ? state.tags : fallback.tags;
```

Si el usuario borra todas las etiquetas, `state.tags` es `[]`, pero al recargar
se rellena con las etiquetas del seed. Evidencia:

```json
{
  "afterDelete": 0,
  "afterReload": 9,
  "tombstones": 9
}
```

**Impacto:** datos borrados reaparecen; el usuario no puede quedarse sin
etiquetas; los tombstones quedan huérfanos respecto de etiquetas activas.

**Corrección:**

```js
const tagSource = Array.isArray(state.tags) ? state.tags : fallback.tags;
```

Revisar también `memberSource` (mismo patrón) para importaciones con cero
miembros.

### Hallazgo A-01 — Normalización v4 sin backup previo (alto)

`store.init` solo hace backup si `fromVersion < SCHEMA_VERSION`. Un estado v4
corrupto o con datos que la normalización repara no tiene backup previo.
Evidencia: estado v4 con `tags: []` → backups `session-start` únicamente;
después de abrir, 9 etiquetas.

**Impacto:** reparaciones silenciosas en la misma versión pueden alterar datos
sin copia previa.

**Corrección:** backup antes de cualquier normalización que cambie datos, o
backup `pre-normalize` cuando `JSON.stringify(loaded) !== JSON.stringify(migrated)`.

### Hallazgo A-04 — Entidad activa + tombstone contradictorio (alto)

`normalizeState` conserva una tarjeta activa y un tombstone con el mismo
`entityId`. Evidencia:

```json
{ "cards": 1, "tombstones": 1 }
```

**Impacto:** un import o backup manipulado deja la entidad visible y “borrada” a
la vez; el Outbox puede emitir upsert mientras existe un delete lógico.

**Corrección:** en normalización, si hay tombstone para una entidad activa,
decidir una política única (tombstone gana y se elimina del estado activo, o se
descarta el tombstone con log) y probarlo.

### Hallazgo M-03 — Pérdida de referencias al normalizar (medio)

La normalización descarta tags/assignees inexistentes y repara IDs duplicados;
no actualiza todas las referencias ni crea backup en v4. En datos importados
manipulados puede perder asignaciones silenciosamente.

**Corrección:** registrar reparaciones, backup previo y tests de importación
adversarial.

---

## 3. Tombstones y Undo/Redo

### Lo que funciona

- Tarjetas, columnas, tableros, miembros y etiquetas dejan tombstones.
- Borrado de tablero en cascada crea tombstones de tablero, columnas y tarjetas.
- Undo restaura entidades y elimina tombstones; redo vuelve a borrar.
- `delete + undo` en Outbox termina en `upsert` y el pendiente se coalesce.
- E2E manual: borrar tarjeta → 8 tarjetas + tombstone; `Ctrl+Z` → 9 tarjetas y
  tombstone 0.

### Hallazgo M-04 — Tombstones sin workspace filtering (medio)

Los tombstones guardan `workspaceId`, pero no se filtran por workspace activo ni
se reconcilian con entidades de otros workspaces. Se agrava con C-01.

### Hallazgo B-01 — Crecimiento sin compactación (bajo)

Tombstones y Outbox crecen indefinidamente. No hay ack de servidor todavía; es
esperado en Stage A, pero debe planificarse para Etapa C.

---

## 4. Outbox v2

### Lo que funciona

- Campos `opId`, `outboxVersion`, `workspaceId`, `clientId`, `baseVersion`,
  `deletedAt` y `createdAt`.
- Migración de registros v1 a v2.
- Coalescencia por `tipo:id`; reintentos idempotentes por clave.
- `delete + undo` deja un `upsert`.
- Dos dispositivos simulados producen el mismo `baseVersion` con `clientId` y
  `opId` distintos.
- La cola está aislada por cuenta (store/outbox por account).

### Hallazgo A-02 — Outbox no se vacía/espera al cerrar (alto)

`js/app.js:155-160` solo llama `store.flush()`. El Outbox escribe de forma
asíncrona (`sync.js:244`); `syncEngine.flush()` existe, pero no se invoca en
`pagehide` ni `visibilitychange`. Evidencia con un outbox lento:

```json
{ "immediate": 0, "later": 1 }
```

**Impacto:** si la pestaña se cierra justo después de un cambio, el estado puede
guardarse y el registro de Outbox no. El cambio queda “sin cola” hasta la
próxima modificación, o viceversa.

**Corrección:** en `pagehide`/`visibilitychange`, esperar
`Promise.all([store.flush(), syncEngine.flush()])`; idealmente unificar estado y
Outbox en una sola transacción para atomicidad.

### Hallazgo A-05 — Dos pestañas de la misma cuenta (alto)

No hay lock ni coordinación entre pestañas. Cada pestaña tiene su propio store y
su propio `baseline`; ambas escriben el mismo `state` y el mismo Outbox por
clave. La última escritura gana y puede sobrescribir operaciones pendientes.
**Corrección:** lock de escritura, `BroadcastChannel` o líder de sincronización;
en Etapa C, merge por versión.

### Hallazgo M-05 — Outbox sobrescribe operaciones pendientes (medio)

La coalescencia por clave es correcta para una entidad, pero una operación nueva
reemplaza el registro anterior. Si el reemplazo ocurre desde otra pestaña o con
un `baseVersion` distinto, la operación previa se pierde sin traza.
**Corrección:** historial de operaciones o comparación de `baseVersion` antes de
reemplazar; log de conflictos.

### Hallazgo M-06 — `clearPending` no es transaccional con import (medio)

La importación llama `syncEngine.clearPending()` y luego `store.replaceState()`.
Si el segundo paso falla, se perdió la cola. Es una operación explícita de
importación, pero conviene hacerla atómica o conservar un backup de cola.

---

## 5. Pruebas adicionales ejecutadas

| Prueba | Resultado |
|---|---|
| Suite unitaria | **35/35 pass** (auditoría original); **41/41** tras 0.4.1 |
| E2E tablero/tarjeta/idioma/miembro/aislamiento | **PASS** |
| Migración v3→v4 con IndexedDB real | **PASS** |
| Backup `pre-migration-v3` | **PASS** |
| Interrupción de guardado en migración | **PASS** |
| Offline con servidor detenido | **PASS** (9 tarjetas, 3 columnas) |
| Dos cuentas: save/load/backup/restore | **PASS** |
| Borrado lógico + undo + Outbox | **PASS** |
| Etiquetas vacías tras reload | **FAIL**: 0 → 9 |
| Dos workspaces en UI | **FAIL**: Board B, Tag B y Miembro B visibles |
| Backup fallido antes de migrar | **FAIL**: v4 guardado sin backup |
| Cambio de cuenta activo en la app | **FAIL**: app sigue en anonymous |
| Outbox asíncrono antes de cierre | **FAIL**: registro no escrito de inmediato |
| Entidad activa + tombstone | **FAIL**: ambas coexisten |

---

## 6. Correcciones necesarias

### Bloqueantes antes de Etapa B

1. **C-03:** no rellenar etiquetas/miembros desde el seed cuando el array existe
   vacío. Test de “borrar todas las etiquetas y recargar”.
2. **C-02:** abortar la migración si el backup no se confirma; conservar el
   estado original. Test de backup fallido.
3. **C-01:** aislar por workspace en store/UI o rechazar estados multi-workspace
   hasta Etapa D. Test con dos workspaces.
4. **A-02:** incluir `syncEngine.flush()` en el cierre y evaluar atomicidad
   estado+Outbox.

### Altas recomendadas antes de Etapa C

5. **A-01:** backup `pre-normalize` cuando la normalización cambie datos.
6. **A-04:** reconciliar entidad activa y tombstone en importación.
7. **A-05/M-05:** coordinación multi-pestaña y detección de reemplazo de
   operaciones pendientes.
8. **A-03:** conectar el cambio de cuenta real con `createStore({accountId})` y
   `createSyncEngine({accountId})`; no dejar solo la infraestructura.

### Medias/bajas

9. **M-01:** rechazar `accountId` inválido en lugar de caer en `anonymous`.
10. **M-02:** comprobar el resultado de `writeAccounts`.
11. **M-03:** backup y log de reparaciones de referencias.
12. **B-01:** plan de compactación de tombstones/Outbox para Etapa C.

---

## 7. Confirmación de integridad

- **Migración normal v3→v4:** integridad confirmada; datos y backup
  verificados.
- **Interrupción de guardado:** integridad confirmada; estado original
  conservado.
- **Borrado/undo/Outbox:** integridad confirmada en los escenarios probados.
- **Aislamiento de almacenamiento:** confirmado entre cuentas.
- **Integridad global:** **no confirmada** en los escenarios C-01, C-02, C-03,
  A-01 y A-04.

Por lo tanto, la Etapa A **no se declara aprobada** todavía.

---

## 7.1 Evidencia de correcciones 0.4.1

- `node --test tests/*.test.mjs`: **41/41 pass**.
- `node tests/e2e.mjs`: **PASS**.
- Backup fallido: `assert.rejects(store.init)` y el almacenamiento conserva
  `schemaVersion: 3`; al reintentar con backup correcto migra a v4.
- Etiquetas: 0 tras borrar todas, 0 tras recargar, 9 tombstones conservados.
- Workspaces: `viewState` y guards impiden leer/modificar tableros, miembros y
  etiquetas del workspace inactivo.
- Outbox: `sync.flush()` espera una escritura lenta; `pagehide`,
  `beforeunload` y `visibilitychange` ejecutan `store.flush()` +
  `syncEngine.flush()`.

## 8. Recomendación para Etapa B

**Los tres bloqueantes C-01, C-02 y C-03 están corregidos en 0.4.1, pero no se
debe iniciar Etapa B hasta repetir esta auditoría con la regresión completa y
recibir aprobación expresa.**

Antes de Etapa B:

1. Revisar los tests de regresión de backup, etiquetas y workspaces.
2. Repetir la migración v3→v4 con un backup real exportado y restaurarlo.
3. Revisar RLS del SQL preliminar con usuario A, usuario B y anónimo.
4. Resolver o aceptar formalmente los pendientes A-01, A-03 y A-05.
5. Conectar Supabase solo con un plan de migración de datos anónimos aprobado.

No se ha conectado Supabase, no se ha iniciado Etapa B y no se han añadido
funcionalidades nuevas durante esta auditoría.
