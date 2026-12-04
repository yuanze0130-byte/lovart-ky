-- Server-only registration. Serializes one node while allowing the explicitly
-- requested 1-8 outputs of a single submission to run concurrently.
create or replace function public.register_canvas_image_run(
 p_request_id uuid, p_user_id text, p_project_id uuid, p_meta jsonb
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_node text := p_meta->>'generatorId'; v_group text := p_meta->>'submissionId';
begin
 if not exists(select 1 from public.projects where id=p_project_id and user_id=p_user_id) then
  raise exception 'IMAGE_PROJECT_NOT_OWNED';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user_id || ':' || p_project_id::text || ':' || coalesce(v_node,p_request_id::text),0));
 if exists(select 1 from public.canvas_image_runs where request_id=p_request_id) then return 'duplicate'; end if;
 if p_meta->>'source'='canvas-image' and v_node is not null then
  if exists(select 1 from public.canvas_image_runs where user_id=p_user_id and project_id=p_project_id
   and meta->>'generatorId'=v_node and status in ('running','outcome_unknown')
   and (meta->>'submissionId' is distinct from v_group or v_group is null)) then return 'node_busy'; end if;
  if v_group is not null and exists(select 1 from public.canvas_image_runs where user_id=p_user_id and project_id=p_project_id
   and meta->>'submissionId'=v_group and
   (meta->>'generatorId' is distinct from v_node or meta->>'submissionIndex'=p_meta->>'submissionIndex'
    or meta->>'submissionCount' is distinct from p_meta->>'submissionCount'
    or meta->>'submissionDigest' is distinct from p_meta->>'submissionDigest')) then return 'group_conflict'; end if;
 end if;
 insert into public.canvas_image_runs(request_id,user_id,project_id,meta) values(p_request_id,p_user_id,p_project_id,p_meta)
 on conflict(request_id) do nothing;
 if not found then return 'duplicate'; end if;
 return 'created';
end $$;
revoke all on function public.register_canvas_image_run(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.register_canvas_image_run(uuid,text,uuid,jsonb) to service_role;
