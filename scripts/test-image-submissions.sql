-- Execute in a transaction and roll back: no real user/project/balance changes.
do $$
declare owner_id text := 'concurrency-acceptance-' || gen_random_uuid()::text;
 project_id uuid := gen_random_uuid(); group_id uuid := gen_random_uuid(); run_id uuid := gen_random_uuid();
 meta jsonb; response text; debit record; balance integer;
begin
 insert into public.projects(id,user_id,title) values(project_id,owner_id,'Disposable concurrency verification');
 meta := jsonb_build_object('generatorId','node-a','source','canvas-image','submissionId',group_id,'submissionIndex',0,'submissionCount',2,'submissionDigest','frozen-input');
 response := public.register_canvas_image_run(run_id,owner_id,project_id,meta);
 if response <> 'created' then raise exception 'first claim failed'; end if;
 if public.register_canvas_image_run(run_id,owner_id,project_id,meta) <> 'duplicate' then raise exception 'request duplicate not blocked'; end if;
 if public.register_canvas_image_run(gen_random_uuid(),owner_id,project_id,meta) <> 'group_conflict' then raise exception 'output duplicate not blocked'; end if;
 if public.register_canvas_image_run(gen_random_uuid(),owner_id,project_id,meta || jsonb_build_object('submissionIndex',1)) <> 'created' then raise exception 'explicit second output blocked'; end if;
 if public.register_canvas_image_run(gen_random_uuid(),owner_id,project_id,meta || jsonb_build_object('submissionId',gen_random_uuid())) <> 'node_busy' then raise exception 'second tab not blocked'; end if;
 if public.register_canvas_image_run(gen_random_uuid(),owner_id,project_id,meta || jsonb_build_object('generatorId','node-b','submissionId',gen_random_uuid())) <> 'created' then raise exception 'independent node blocked'; end if;
 update public.canvas_image_runs set status='outcome_unknown' where request_id=run_id;
 if public.register_canvas_image_run(gen_random_uuid(),owner_id,project_id,meta || jsonb_build_object('submissionId',gen_random_uuid())) <> 'node_busy' then raise exception 'unknown outcome resubmitted'; end if;
 begin
  perform public.register_canvas_image_run(gen_random_uuid(),'wrong-owner',project_id,meta);
  raise exception 'ownership not enforced';
 exception when others then
  if sqlerrm <> 'IMAGE_PROJECT_NOT_OWNED' then raise; end if;
 end;
 insert into public.user_credits(user_id,credits) values(owner_id,5);
 select * into debit from public.consume_credits_atomic(owner_id,1,'generate_image','Disposable verification',run_id::text,'image_generation','{}'::jsonb);
 if not debit.success or debit.idempotent then raise exception 'initial debit failed'; end if;
 select * into debit from public.consume_credits_atomic(owner_id,1,'generate_image','Disposable verification',run_id::text,'image_generation','{}'::jsonb);
 select credits into balance from public.user_credits where user_id=owner_id;
 if not debit.idempotent or balance <> 4 then raise exception 'duplicate debit'; end if;
 if (select count(*) from public.credit_transactions where user_id=owner_id) <> 1 then raise exception 'duplicate transaction'; end if;
 if has_function_privilege('anon','public.register_canvas_image_run(uuid,text,uuid,jsonb)','EXECUTE')
  or has_function_privilege('authenticated','public.register_canvas_image_run(uuid,text,uuid,jsonb)','EXECUTE') then raise exception 'public RPC access'; end if;
end $$;
select 'PASS registration, distinct outputs, cross-tab exclusion, independent nodes, unknown guard, ownership, duplicate debit and grants; rolled back' as verification;
