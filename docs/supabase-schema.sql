-- ============================================================================
-- Kanso — esquema preliminar de Supabase (Etapa A, NO ejecutado todavía)
-- ============================================================================
-- Este archivo es una propuesta para revisar antes de la Etapa B. No se ha
-- conectado Supabase y no se ha ejecutado en ningún proyecto.
--
-- Decisiones:
--  * IDs de tableros/tarjetas/etiquetas/miembros: text, para conservar los IDs
--    que ya existen en IndexedDB y evitar remapeos.
--  * IDs de auth/workspace: uuid.
--  * Borrado lógico con deleted_at + change_log para sync incremental.
--  * RLS en todas las tablas. El cliente usa solo anon key; service_role no
--    debe llegar nunca al navegador.
--  * Las escrituras de sync pasan por RPC transaccional, no por tablas sueltas.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------------
do $$
begin
  create type public.workspace_role as enum (
    'owner', 'admin', 'editor', 'commenter', 'viewer'
  );
exception when duplicate_object then null;
end $$;

do $$
begin
  create type public.member_status as enum ('active', 'invited', 'contact');
exception when duplicate_object then null;
end $$;

do $$
begin
  create type public.change_action as enum ('upsert', 'delete');
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------------
-- Perfiles y workspaces
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Usuario',
  avatar_color text not null default '#6d5efc',
  locale text not null default 'es',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid not null references auth.users(id) on delete restrict,
  plan text not null default 'free',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.workspace_members (
  id text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null,
  initials text not null default '',
  color text not null default '#6d5efc',
  role public.workspace_role not null default 'editor',
  status public.member_status not null default 'contact',
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create unique index if not exists workspace_members_user_unique
  on public.workspace_members(workspace_id, user_id)
  where user_id is not null and deleted_at is null;

create index if not exists workspace_members_workspace_idx
  on public.workspace_members(workspace_id);

create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  role public.workspace_role not null default 'editor',
  token text not null unique default encode(gen_random_bytes(24), 'hex'),
  invited_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Contenido
-- ---------------------------------------------------------------------------
create table if not exists public.boards (
  id text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  emoji text not null default '🗂️',
  color text not null default '#6d5efc',
  description text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create table if not exists public.board_members (
  board_id text not null references public.boards(id) on delete cascade,
  workspace_member_id text not null references public.workspace_members(id) on delete cascade,
  role public.workspace_role not null default 'viewer',
  created_at timestamptz not null default now(),
  primary key (board_id, workspace_member_id)
);

create table if not exists public.board_stars (
  board_id text not null references public.boards(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, user_id)
);

create table if not exists public.columns (
  id text primary key,
  board_id text not null references public.boards(id) on delete cascade,
  name text not null,
  color text not null default '#6d5efc',
  "order" numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create table if not exists public.cards (
  id text primary key,
  board_id text not null references public.boards(id) on delete cascade,
  column_id text not null references public.columns(id) on delete cascade,
  key text not null,
  title text not null,
  description text not null default '',
  due_date date,
  priority text not null default 'medium',
  progress integer not null default 0,
  "order" numeric not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create unique index if not exists cards_board_key_unique
  on public.cards(board_id, key)
  where deleted_at is null;

create index if not exists cards_column_order_idx
  on public.cards(column_id, "order");

create table if not exists public.tags (
  id text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  label text not null,
  color text not null default '#6d5efc',
  bg text not null default '#eef2ff',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create table if not exists public.card_tags (
  card_id text not null references public.cards(id) on delete cascade,
  tag_id text not null references public.tags(id) on delete cascade,
  primary key (card_id, tag_id)
);

create table if not exists public.card_assignees (
  card_id text not null references public.cards(id) on delete cascade,
  workspace_member_id text not null references public.workspace_members(id) on delete cascade,
  primary key (card_id, workspace_member_id)
);

create table if not exists public.tasks (
  id text primary key,
  card_id text not null references public.cards(id) on delete cascade,
  text text not null,
  done boolean not null default false,
  "order" numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create table if not exists public.comments (
  id text primary key,
  card_id text not null references public.cards(id) on delete cascade,
  author_member_id text references public.workspace_members(id) on delete set null,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

-- ---------------------------------------------------------------------------
-- Change log (pull incremental)
-- ---------------------------------------------------------------------------
create table if not exists public.change_log (
  seq bigserial primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  entity_type text not null,
  entity_id text not null,
  action public.change_action not null,
  payload jsonb,
  version bigint not null default 0,
  actor_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists change_log_workspace_seq_idx
  on public.change_log(workspace_id, seq);

-- ---------------------------------------------------------------------------
-- Helpers RLS (security definer para evitar recursión)
-- ---------------------------------------------------------------------------
create or replace function public.is_workspace_member(p_workspace uuid)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace
      and wm.user_id = auth.uid()
      and wm.status = 'active'
      and wm.deleted_at is null
  );
$$;

create or replace function public.workspace_role_for(p_workspace uuid)
returns public.workspace_role
language sql stable security definer
set search_path = public, auth
as $$
  select wm.role
  from public.workspace_members wm
  where wm.workspace_id = p_workspace
    and wm.user_id = auth.uid()
    and wm.status = 'active'
    and wm.deleted_at is null
  limit 1;
$$;

create or replace function public.can_read_workspace(p_workspace uuid)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select public.is_workspace_member(p_workspace);
$$;

create or replace function public.can_edit_workspace(p_workspace uuid)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select public.workspace_role_for(p_workspace) in ('owner', 'admin', 'editor');
$$;

create or replace function public.can_admin_workspace(p_workspace uuid)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select public.workspace_role_for(p_workspace) in ('owner', 'admin');
$$;

create or replace function public.can_read_board(p_board text)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.boards b
    where b.id = p_board
      and b.deleted_at is null
      and public.can_read_workspace(b.workspace_id)
  );
$$;

create or replace function public.can_edit_board(p_board text)
returns boolean
language sql stable security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.boards b
    where b.id = p_board
      and b.deleted_at is null
      and public.can_edit_workspace(b.workspace_id)
  );
$$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.invitations enable row level security;
alter table public.boards enable row level security;
alter table public.board_members enable row level security;
alter table public.board_stars enable row level security;
alter table public.columns enable row level security;
alter table public.cards enable row level security;
alter table public.tags enable row level security;
alter table public.card_tags enable row level security;
alter table public.card_assignees enable row level security;
alter table public.tasks enable row level security;
alter table public.comments enable row level security;
alter table public.change_log enable row level security;

-- Perfiles: cada usuario ve y edita el suyo; miembros de un workspace pueden
-- ver perfiles de compañeros (ajustar si se quiere privacidad total).
create policy profiles_self_select on public.profiles
  for select using (
    id = auth.uid()
    or exists (
      select 1 from public.workspace_members me
      join public.workspace_members other
        on other.workspace_id = me.workspace_id
      where me.user_id = auth.uid()
        and other.user_id = profiles.id
        and me.status = 'active'
    )
  );

create policy profiles_self_update on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Workspaces
create policy workspaces_select on public.workspaces
  for select using (public.is_workspace_member(id));

create policy workspaces_insert on public.workspaces
  for insert with check (owner_id = auth.uid());

create policy workspaces_update on public.workspaces
  for update using (public.can_admin_workspace(id));

-- Miembros
create policy members_select on public.workspace_members
  for select using (public.is_workspace_member(workspace_id));

create policy members_insert on public.workspace_members
  for insert with check (public.can_admin_workspace(workspace_id));

create policy members_update on public.workspace_members
  for update using (public.can_admin_workspace(workspace_id));

create policy members_delete on public.workspace_members
  for delete using (public.can_admin_workspace(workspace_id));

-- Invitaciones
create policy invitations_admin on public.invitations
  for all using (public.can_admin_workspace(workspace_id))
  with check (public.can_admin_workspace(workspace_id));

-- Tableros
create policy boards_select on public.boards
  for select using (public.can_read_workspace(workspace_id));

create policy boards_write on public.boards
  for all using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id));

create policy board_members_select on public.board_members
  for select using (public.can_read_board(board_id));

create policy board_members_write on public.board_members
  for all using (public.can_admin_workspace(
    (select workspace_id from public.boards where id = board_id)
  ))
  with check (public.can_admin_workspace(
    (select workspace_id from public.boards where id = board_id)
  ));

create policy board_stars_own on public.board_stars
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.can_read_board(board_id));

-- Columnas y tarjetas
create policy columns_select on public.columns
  for select using (public.can_read_board(board_id));

create policy columns_write on public.columns
  for all using (public.can_edit_board(board_id))
  with check (public.can_edit_board(board_id));

create policy cards_select on public.cards
  for select using (public.can_read_board(board_id));

create policy cards_write on public.cards
  for all using (public.can_edit_board(board_id))
  with check (public.can_edit_board(board_id));

-- Etiquetas
create policy tags_select on public.tags
  for select using (public.can_read_workspace(workspace_id));

create policy tags_write on public.tags
  for all using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id));

-- Relaciones
create policy card_tags_select on public.card_tags
  for select using (public.can_read_board(
    (select board_id from public.cards where id = card_id)
  ));

create policy card_tags_write on public.card_tags
  for all using (public.can_edit_board(
    (select board_id from public.cards where id = card_id)
  ))
  with check (public.can_edit_board(
    (select board_id from public.cards where id = card_id)
  ));

create policy card_assignees_select on public.card_assignees
  for select using (public.can_read_board(
    (select board_id from public.cards where id = card_id)
  ));

create policy card_assignees_write on public.card_assignees
  for all using (public.can_edit_board(
    (select board_id from public.cards where id = card_id)
  ))
  with check (public.can_edit_board(
    (select board_id from public.cards where id = card_id)
  ));

-- Tareas
create policy tasks_select on public.tasks
  for select using (public.can_read_board(
    (select board_id from public.cards where id = card_id)
  ));

create policy tasks_write on public.tasks
  for all using (public.can_edit_board(
    (select board_id from public.cards where id = card_id)
  ))
  with check (public.can_edit_board(
    (select board_id from public.cards where id = card_id)
  ));

-- Comentarios: lectura por tablero; escritura para editor/commenter. Los
-- viewers no comentan. El autor solo puede editar/borrar los suyos.
create policy comments_select on public.comments
  for select using (public.can_read_board(
    (select board_id from public.cards where id = card_id)
  ));

create policy comments_insert on public.comments
  for insert with check (
    public.can_edit_board((select board_id from public.cards where id = card_id))
    or public.workspace_role_for(
      (select b.workspace_id from public.boards b
       join public.cards c on c.board_id = b.id
       where c.id = card_id)
    ) in ('owner', 'admin', 'editor', 'commenter')
  );

create policy comments_update on public.comments
  for update using (
    author_member_id in (
      select id from public.workspace_members
      where user_id = auth.uid()
    )
  );

-- Change log: solo lectura para miembros. Las escrituras las hace la RPC
-- `apply_changes` como security definer, no el cliente.
create policy change_log_select on public.change_log
  for select using (public.can_read_workspace(workspace_id));

-- ---------------------------------------------------------------------------
-- RPC preliminar de sync (se completa en Etapa C)
-- ---------------------------------------------------------------------------
create or replace function public.pull_changes(
  p_workspace uuid,
  p_since bigint default 0
)
returns setof public.change_log
language sql stable security definer
set search_path = public, auth
as $$
  select *
  from public.change_log
  where workspace_id = p_workspace
    and seq > p_since
    and public.can_read_workspace(p_workspace)
  order by seq asc;
$$;

create or replace function public.apply_changes(
  p_workspace uuid,
  p_ops jsonb
)
returns jsonb
language plpgsql security definer
set search_path = public, auth
as $$
begin
  if not public.can_edit_workspace(p_workspace) then
    raise exception 'Sin permiso para escribir en el workspace';
  end if;

  -- TODO Etapa C:
  --   1. Validar y recorrer p_ops.
  --   2. Comprobar baseVersion y resolver LWW.
  --   3. Aplicar upsert/delete con deleted_at.
  --   4. Incrementar version.
  --   5. Insertar en change_log.
  --   6. Devolver applied/rejected.
  return jsonb_build_object(
    'applied', '[]'::jsonb,
    'rejected', '[]'::jsonb,
    'workspaceId', p_workspace
  );
end;
$$;

revoke all on function public.apply_changes(uuid, jsonb) from public;
grant execute on function public.apply_changes(uuid, jsonb) to authenticated;
grant execute on function public.pull_changes(uuid, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- Recordatorios de seguridad para la Etapa B
-- ---------------------------------------------------------------------------
-- 1. Probar RLS con usuario A, usuario B y anónimo.
-- 2. No exponer service_role en el cliente.
-- 3. No permitir INSERT/UPDATE directo a change_log desde el cliente.
-- 4. Revisar que las funciones security definer tengan search_path fijo.
-- 5. Las políticas de board_members y comentarios son propuestas; validar
--    con casos reales antes de producción.
