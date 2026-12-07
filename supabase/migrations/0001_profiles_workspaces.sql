-- Kanso Etapa B — perfiles, workspaces y membresías
-- Ejecutar como migración versionada en Supabase (no en el cliente).

create extension if not exists pgcrypto;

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

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Usuario',
  avatar_color text not null default '#6d5efc',
  locale text not null default 'es',
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create table if not exists public.workspaces (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  name text not null,
  owner_id uuid not null references auth.users(id) on delete restrict,
  plan text not null default 'free',
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  deleted_at timestamptz
);

create table if not exists public.workspace_members (
  id text primary key default pg_catalog.gen_random_uuid()::text,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null,
  initials text not null default '',
  color text not null default '#6d5efc',
  role public.workspace_role not null default 'editor',
  status public.member_status not null default 'contact',
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  deleted_at timestamptz,
  version bigint not null default 0
);

create unique index if not exists workspace_members_user_unique
  on public.workspace_members(workspace_id, user_id)
  where user_id is not null and deleted_at is null;

create index if not exists workspace_members_workspace_idx
  on public.workspace_members(workspace_id);

-- Invariante: como máximo un owner legítimo por workspace.
-- Si ya existieran datos con varios owners, esta migración fallará y habrá
-- que revisar/reparar esos datos antes de continuar.
create unique index if not exists workspace_members_one_owner
  on public.workspace_members(workspace_id)
  where role = 'owner' and deleted_at is null;

drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists workspaces_updated_at on public.workspaces;
create trigger workspaces_updated_at
  before update on public.workspaces
  for each row execute function public.set_updated_at();

drop trigger if exists workspace_members_updated_at on public.workspace_members;
create trigger workspace_members_updated_at
  before update on public.workspace_members
  for each row execute function public.set_updated_at();

-- Crea perfil, workspace personal y membresía owner al registrarse.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_workspace_id uuid;
begin
  v_name := coalesce(
    nullif(new.raw_user_meta_data->>'display_name', ''),
    nullif(pg_catalog.split_part(coalesce(new.email, ''), '@', 1), ''),
    'Usuario'
  );

  insert into public.profiles (id, display_name)
  values (new.id, pg_catalog.left(v_name, 80))
  on conflict (id) do nothing;

  insert into public.workspaces (name, owner_id, plan)
  values (pg_catalog.left(v_name || ' — Espacio', 80), new.id, 'free')
  returning id into v_workspace_id;

  insert into public.workspace_members (
    workspace_id, user_id, display_name, initials, role, status
  )
  values (
    v_workspace_id,
    new.id,
    pg_catalog.left(v_name, 80),
    pg_catalog.upper(pg_catalog.left(v_name, 2)),
    'owner',
    'active'
  )
  on conflict do nothing;

  return new;
end;
$$;

-- El SQL Editor de Supabase ejecuta como postgres (current_user/session_user).
-- Lo hacemos explícito para que el trigger de alta siga siendo privilegiado
-- aunque la migración se aplique desde otra conexión administrativa.
alter function public.handle_new_user() owner to postgres;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Helpers RLS: security definer evita recursión al consultar membresías.
create or replace function public.is_workspace_member(p_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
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
language sql
stable
security definer
set search_path = ''
as $$
  select wm.role
  from public.workspace_members wm
  where wm.workspace_id = p_workspace
    and wm.user_id = auth.uid()
    and wm.status = 'active'
    and wm.deleted_at is null
  limit 1;
$$;

create or replace function public.can_admin_workspace(p_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.workspace_role_for(p_workspace) in ('owner', 'admin');
$$;

revoke all on function public.is_workspace_member(uuid) from public;
revoke all on function public.workspace_role_for(uuid) from public;
revoke all on function public.can_admin_workspace(uuid) from public;
grant execute on function public.is_workspace_member(uuid) to authenticated;
grant execute on function public.workspace_role_for(uuid) to authenticated;
grant execute on function public.can_admin_workspace(uuid) to authenticated;
