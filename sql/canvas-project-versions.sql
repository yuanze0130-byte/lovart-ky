-- Atomic project documents. Only server-side authenticated routes call these RPCs.
alter table public.projects add column if not exists revision bigint not null default 0;
alter table public.projects add column if not exists viewport jsonb;
create table if not exists public.canvas_project_versions (
  project_id uuid not null references public.projects(id) on delete cascade,
  revision bigint not null,
  title text not null,
  elements jsonb not null,
  viewport jsonb,
  created_at timestamptz not null default now(),
  primary key(project_id, revision)
);
alter table public.canvas_project_versions enable row level security;
revoke all on public.canvas_project_versions from public, anon, authenticated;
grant all on public.canvas_project_versions to service_role;

-- Older clients still write individual rows. Those writes must invalidate newer
-- clients' revision tokens instead of silently being overwritten.
create or replace function public.bump_canvas_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('doodleverse.atomic_save', true) is distinct from 'on' then
    update public.projects set revision = revision + 1
    where id = case when TG_OP = 'DELETE' then old.project_id else new.project_id end;
  end if;
  return null;
end $$;
revoke all on function public.bump_canvas_revision() from public, anon, authenticated;
drop trigger if exists canvas_revision_changed on public.canvas_elements;
create trigger canvas_revision_changed after insert or update or delete on public.canvas_elements
for each row execute function public.bump_canvas_revision();

create or replace function public.bump_canvas_title_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_setting('doodleverse.atomic_save', true) is distinct from 'on'
    and (new.title is distinct from old.title or new.viewport is distinct from old.viewport) then
    new.revision := old.revision + 1;
  end if;
  return new;
end $$;
drop trigger if exists canvas_title_revision_changed on public.projects;
create trigger canvas_title_revision_changed before update on public.projects
for each row execute function public.bump_canvas_title_revision();

create or replace function public.load_canvas_document(p_project_id uuid, p_user_id text)
returns jsonb language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object('id',p.id,'title',p.title,'revision',p.revision,'viewport',p.viewport,
   'elements',coalesce((select jsonb_agg(e.element_data order by e.updated_at desc,e.id)
     from public.canvas_elements e where e.project_id=p.id),'[]'::jsonb))
 from public.projects p where p.id=p_project_id and p.user_id=p_user_id
$$;

create or replace function public.save_canvas_document(
 p_project_id uuid, p_user_id text, p_expected_revision bigint,
 p_title text, p_elements jsonb, p_viewport jsonb default null
) returns bigint language plpgsql security invoker set search_path = '' as $$
declare
 v_project public.projects%rowtype;
 v_old_elements jsonb;
 v_revision bigint;
begin
 if p_user_id is null or p_user_id='' or p_title is null or length(p_title)>500
   or jsonb_typeof(p_elements) is distinct from 'array'
   or jsonb_array_length(p_elements)>5000 or octet_length(p_elements::text)>20000000 then
   raise exception 'INVALID_CANVAS_DOCUMENT';
 end if;
 if exists(select 1 from jsonb_array_elements(p_elements) e
   where jsonb_typeof(e) is distinct from 'object' or coalesce(e->>'id','')=''
     or coalesce(e->>'type','')='' or jsonb_typeof(e->'x') is distinct from 'number'
     or jsonb_typeof(e->'y') is distinct from 'number')
   or (select count(*) from jsonb_array_elements(p_elements)) <>
      (select count(distinct e->>'id') from jsonb_array_elements(p_elements) e) then
   raise exception 'INVALID_CANVAS_ELEMENTS';
 end if;
 -- Serialize both initial creation and subsequent saves for this project.
 perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 0));
 select * into v_project from public.projects where id=p_project_id for update;
 if not found then
   if p_expected_revision <> -1 then raise exception 'CANVAS_NOT_FOUND'; end if;
   insert into public.projects(id,user_id,title) values(p_project_id,p_user_id,p_title)
   returning * into v_project;
 elsif v_project.user_id<>p_user_id then
   raise exception 'CANVAS_NOT_FOUND';
 elsif v_project.revision<>p_expected_revision then
   raise exception 'CANVAS_REVISION_CONFLICT';
 end if;
 select coalesce(jsonb_agg(element_data order by updated_at desc,id),'[]'::jsonb)
 into v_old_elements from public.canvas_elements where project_id=p_project_id;
 insert into public.canvas_project_versions(project_id,revision,title,elements,viewport)
 values(p_project_id,v_project.revision,v_project.title,v_old_elements,v_project.viewport)
 on conflict do nothing;
 perform set_config('doodleverse.atomic_save','on',true);
 delete from public.canvas_elements where project_id=p_project_id;
 insert into public.canvas_elements(project_id,element_data)
 select p_project_id,e from jsonb_array_elements(p_elements) e;
 update public.projects set title=p_title, viewport=p_viewport,
   revision=v_project.revision+1, updated_at=now()
 where id=p_project_id returning revision into v_revision;
 update public.canvas_image_runs set acknowledged=true
 where project_id=p_project_id and user_id=p_user_id and status='succeeded'
   and request_id::text in (select e->'generationMetadata'->>'recoveryRequestId' from jsonb_array_elements(p_elements) e);
 update public.video_generation_jobs set acknowledged=true
 where project_id=p_project_id and user_id=p_user_id and status='succeeded'
   and (request_id in (select e->'generationMetadata'->>'recoveryRequestId' from jsonb_array_elements(p_elements) e where e->>'type'='video')
     or task_id in (select e->'generationMetadata'->>'taskId' from jsonb_array_elements(p_elements) e where e->>'type'='video'));
 perform set_config('doodleverse.atomic_save','off',true);
 delete from public.canvas_project_versions where project_id=p_project_id and revision not in
   (select revision from public.canvas_project_versions where project_id=p_project_id order by revision desc limit 30);
 return v_revision;
end $$;
revoke all on function public.load_canvas_document(uuid,text) from public,anon,authenticated;
revoke all on function public.save_canvas_document(uuid,text,bigint,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.load_canvas_document(uuid,text) to service_role;
grant execute on function public.save_canvas_document(uuid,text,bigint,text,jsonb,jsonb) to service_role;

create or replace function public.canvas_document_history(p_project_id uuid, p_user_id text, p_revision bigint default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
 select coalesce(jsonb_agg(jsonb_build_object('revision',v.revision,'title',v.title,
   'createdAt',v.created_at,'elementCount',jsonb_array_length(v.elements),
   'elements',case when p_revision is not null then v.elements else null end,
   'viewport',v.viewport) order by v.revision desc),'[]'::jsonb)
 from public.canvas_project_versions v join public.projects p on p.id=v.project_id
 where p.id=p_project_id and p.user_id=p_user_id and (p_revision is null or v.revision=p_revision)
$$;
revoke all on function public.canvas_document_history(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.canvas_document_history(uuid,text,bigint) to service_role;

create table if not exists public.canvas_image_runs (
 request_id uuid primary key, user_id text not null,
 project_id uuid not null references public.projects(id) on delete cascade,
 status text not null default 'running' check(status in ('running','succeeded','failed','outcome_unknown')),
 acknowledged boolean not null default false,
 result jsonb, meta jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists canvas_image_runs_project_idx on public.canvas_image_runs(project_id, created_at desc);
alter table public.canvas_image_runs enable row level security;
revoke all on public.canvas_image_runs from public,anon,authenticated;
grant all on public.canvas_image_runs to service_role;
