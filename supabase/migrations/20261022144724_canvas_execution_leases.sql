-- Shared admission control for all paid AI entrypoints. Service-role only.
create table public.ai_execution_leases (
  request_id text primary key,
  user_id text not null,
  scope text not null,
  lease_token uuid not null,
  status text not null check (status in ('active','released')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index ai_execution_leases_active_idx on public.ai_execution_leases (user_id, expires_at) where status = 'active';
alter table public.ai_execution_leases enable row level security;
revoke all on public.ai_execution_leases from public, anon, authenticated;
grant select, insert, update, delete on public.ai_execution_leases to service_role;

create function public.acquire_canvas_ai_execution(
  p_request_id text, p_user_id text, p_scope text, p_lease_token uuid,
  p_user_limit integer, p_global_limit integer
) returns text language plpgsql security invoker set search_path = '' as $$
declare existing public.ai_execution_leases; active_user integer; active_global integer;
begin
  if p_request_id is null or length(p_request_id) not between 1 and 200
     or p_user_id is null or length(p_user_id) not between 1 and 200
     or p_scope is null or length(p_scope) not between 1 and 100
     or p_lease_token is null or p_user_limit is null or p_global_limit is null
     or p_user_limit not between 1 and 4 or p_global_limit not between 1 and 32 then
    raise exception 'Invalid execution identity or limits';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7260152201::bigint);
  select * into existing from public.ai_execution_leases where request_id = p_request_id;
  if found then
    -- Repeating an uncertain acquisition may recover only its original lease.
    if existing.user_id = p_user_id and existing.lease_token = p_lease_token
       and existing.status = 'active' and existing.expires_at > now() then return 'acquired'; end if;
    return 'duplicate';
  end if;
  select count(*), count(*) filter (where user_id = p_user_id)
    into active_global, active_user from public.ai_execution_leases
    where status = 'active' and expires_at > now();
  if active_user >= p_user_limit then return 'user_busy'; end if;
  if active_global >= p_global_limit then return 'global_busy'; end if;
  insert into public.ai_execution_leases(request_id,user_id,scope,lease_token,status,expires_at)
    values(p_request_id,p_user_id,p_scope,p_lease_token,'active',now()+interval '20 minutes');
  return 'acquired';
end $$;

create function public.release_canvas_ai_execution(p_request_id text, p_user_id text, p_lease_token uuid)
returns void language sql security invoker set search_path = '' as $$
  update public.ai_execution_leases set status='released', expires_at=now()
  where request_id=p_request_id and user_id=p_user_id and lease_token=p_lease_token and status='active';
$$;
revoke all on function public.acquire_canvas_ai_execution(text,text,text,uuid,integer,integer) from public,anon,authenticated;
revoke all on function public.release_canvas_ai_execution(text,text,uuid) from public,anon,authenticated;
grant execute on function public.acquire_canvas_ai_execution(text,text,text,uuid,integer,integer) to service_role;
grant execute on function public.release_canvas_ai_execution(text,text,uuid) to service_role;
