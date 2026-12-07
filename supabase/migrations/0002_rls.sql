-- Kanso Etapa B — RLS y protección de propiedad.
-- Principio: el cliente nunca recibe service_role; todo pasa por anon key + RLS.
--
-- Defensa en profundidad:
--   1. RLS decide qué filas puede ver/modificar cada usuario.
--   2. Triggers BEFORE protegen invariantes que RLS no puede comparar bien
--      (owner_id, rol owner, identidad de una membresía).
--   3. Una RPC SECURITY DEFINER es la única vía para transferir la propiedad.
--   4. Grants por columna impiden que la API REST cambie owner_id/user_id/
--      workspace_id directamente.

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;

-- El acceso anónimo no necesita tablas privadas.
revoke all on public.profiles from anon;
revoke all on public.workspaces from anon;
revoke all on public.workspace_members from anon;

grant select, update on public.profiles to authenticated;

-- owner_id no se concede: solo la RPC de transferencia puede cambiarlo.
-- INSERT tampoco se concede: el workspace personal nace del trigger de Auth
-- (SECURITY DEFINER). Así no se pueden crear workspaces huérfanos sin membresía.
grant select, delete on public.workspaces to authenticated;
grant update (
  name,
  plan,
  deleted_at,
  updated_at
) on public.workspaces to authenticated;

-- user_id y workspace_id no se conceden: una membresía no cambia de identidad.
grant select, insert, delete on public.workspace_members to authenticated;
grant update (
  display_name,
  initials,
  color,
  role,
  status,
  deleted_at,
  updated_at,
  version
) on public.workspace_members to authenticated;

-- ---------------------------------------------------------------------------
-- Protección de owner_id
-- ---------------------------------------------------------------------------
create or replace function public.protect_workspace_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.owner_id is distinct from old.owner_id then
    -- current_user es 'postgres' cuando la actualización viene de la RPC
    -- SECURITY DEFINER. Un UPDATE directo autenticado no puede hacerlo.
    if current_user not in ('postgres', 'supabase_admin') then
      raise exception 'Solo una transferencia controlada puede cambiar owner_id';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_workspace_owner on public.workspaces;
create trigger protect_workspace_owner
  before update on public.workspaces
  for each row execute function public.protect_workspace_owner();

-- ---------------------------------------------------------------------------
-- Existencia del workspace para distinguir DELETE directo de cascada
-- ---------------------------------------------------------------------------
-- Durante un DELETE del workspace, PostgreSQL elimina primero la fila padre
-- y después ejecuta la cascada sobre workspace_members. Esta función permite
-- que el trigger diferencie una baja directa de una baja en cascada.
-- No es SECURITY DEFINER a propósito: se ejecuta con RLS y solo devuelve
-- true a quien ya puede ver el workspace. Así no se convierte en un oráculo
-- de existencia para usuarios ajenos.
-- VOLATILE a propósito: durante la cascada necesitamos ver el estado actual
-- de la fila padre, no un snapshot STABLE de la consulta exterior.
create or replace function public.workspace_exists(p_workspace uuid)
returns boolean
language sql
volatile
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspaces w
    where w.id = p_workspace
  );
$$;

revoke all on function public.workspace_exists(uuid) from public;
grant execute on function public.workspace_exists(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Protección de identidad y rol de las membresías
-- ---------------------------------------------------------------------------
create or replace function public.protect_workspace_member()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  privileged boolean := current_user in ('postgres', 'supabase_admin');
begin
  if tg_op = 'INSERT' then
    if new.role = 'owner' and not privileged then
      raise exception 'Solo una transferencia controlada puede asignar el rol owner';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.workspace_id is distinct from old.workspace_id
       or new.user_id is distinct from old.user_id then
      raise exception 'No se puede cambiar workspace_id ni user_id de una membresía';
    end if;

    -- Nadie puede tocar una membresía owner por UPDATE directo, ni siquiera
    -- el propio owner. Para transferir se usa transfer_workspace_ownership().
    if (old.role = 'owner' or new.role = 'owner') and not privileged then
      raise exception 'La membresía del propietario solo cambia con transfer_workspace_ownership()';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.role = 'owner' and not privileged then
      -- Si el workspace padre todavía existe, es un DELETE directo de la
      -- membresía y debe bloquearse. Si ya no existe, estamos dentro de la
      -- cascada de un DELETE del workspace autorizado por RLS al owner.
      if public.workspace_exists(old.workspace_id) then
        raise exception 'El propietario no puede eliminarse con un DELETE directo';
      end if;
    end if;
    return old;
  end if;

  return new;
end;
$$;

drop trigger if exists protect_workspace_member on public.workspace_members;
create trigger protect_workspace_member
  before insert or update or delete on public.workspace_members
  for each row execute function public.protect_workspace_member();

-- ---------------------------------------------------------------------------
-- RPC controlada para transferir la propiedad
-- ---------------------------------------------------------------------------
create or replace function public.transfer_workspace_ownership(
  p_workspace uuid,
  p_new_owner uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_old_member_id text;
  v_new_member_id text;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada';
  end if;

  select owner_id
    into v_owner
    from public.workspaces
   where id = p_workspace
     and deleted_at is null
   for update;

  if v_owner is null then
    raise exception 'Workspace no encontrado';
  end if;

  if v_owner <> auth.uid() then
    raise exception 'Solo el propietario puede transferir la propiedad';
  end if;

  if p_new_owner = v_owner then
    raise exception 'El nuevo propietario debe ser distinto del actual';
  end if;

  select id
    into v_old_member_id
    from public.workspace_members
   where workspace_id = p_workspace
     and user_id = v_owner
     and role = 'owner'
     and deleted_at is null
   for update;

  if v_old_member_id is null then
    raise exception 'La membresía owner actual no existe o es inconsistente';
  end if;

  select id
    into v_new_member_id
    from public.workspace_members
   where workspace_id = p_workspace
     and user_id = p_new_owner
     and status = 'active'
     and deleted_at is null
   for update;

  if v_new_member_id is null then
    raise exception 'El nuevo propietario debe ser miembro activo del workspace';
  end if;

  -- El índice único parcial garantiza que nunca haya dos owners.
  update public.workspace_members
     set role = 'admin'
   where id = v_old_member_id;

  update public.workspace_members
     set role = 'owner'
   where id = v_new_member_id;

  update public.workspaces
     set owner_id = p_new_owner
   where id = p_workspace;
end;
$$;

-- Fix explícito del propietario: los triggers comparan current_user con
-- postgres/supabase_admin. El SQL Editor confirmó current_user = postgres.
alter function public.transfer_workspace_ownership(uuid, uuid) owner to postgres;

revoke all on function public.transfer_workspace_ownership(uuid, uuid) from public;
grant execute on function public.transfer_workspace_ownership(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member on public.workspaces
  for select to authenticated
  using (public.is_workspace_member(id));

-- Sin INSERT directo: el workspace personal se crea desde handle_new_user().
-- Si en el futuro se permiten workspaces adicionales, debe hacerse con una RPC
-- que cree workspace + membresía owner en la misma transacción.
drop policy if exists workspaces_insert_owner on public.workspaces;

drop policy if exists workspaces_update_admin on public.workspaces;
create policy workspaces_update_admin on public.workspaces
  for update to authenticated
  using (public.can_admin_workspace(id))
  with check (public.can_admin_workspace(id));

drop policy if exists workspaces_delete_owner on public.workspaces;
create policy workspaces_delete_owner on public.workspaces
  for delete to authenticated
  using (owner_id = auth.uid());

drop policy if exists members_select_workspace on public.workspace_members;
create policy members_select_workspace on public.workspace_members
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- El owner puede gestionar miembros normales. Un admin no puede insertar,
-- modificar ni borrar una membresía owner.
drop policy if exists members_insert_admin on public.workspace_members;
create policy members_insert_admin on public.workspace_members
  for insert to authenticated
  with check (
    public.can_admin_workspace(workspace_id)
    and (
      role <> 'owner'
      or public.workspace_role_for(workspace_id) = 'owner'
    )
  );

drop policy if exists members_update_admin on public.workspace_members;
create policy members_update_admin on public.workspace_members
  for update to authenticated
  using (
    public.can_admin_workspace(workspace_id)
    and (
      role <> 'owner'
      or public.workspace_role_for(workspace_id) = 'owner'
    )
  )
  with check (
    public.can_admin_workspace(workspace_id)
    and (
      role <> 'owner'
      or public.workspace_role_for(workspace_id) = 'owner'
    )
  );

drop policy if exists members_delete_admin on public.workspace_members;
create policy members_delete_admin on public.workspace_members
  for delete to authenticated
  using (
    public.can_admin_workspace(workspace_id)
    and (
      role <> 'owner'
      or public.workspace_role_for(workspace_id) = 'owner'
    )
  );
