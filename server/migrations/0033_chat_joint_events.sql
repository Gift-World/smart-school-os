-- 0033: staff chat and joint events between schools.
--
--   chat_threads     one-to-one chats, groups and channels (a channel: only admins write)
--   chat_members     who is in a chat, what has reached them, what they have read, who is typing
--   chat_messages    messages (reply, edit, delete)
--   chat_files       photos and documents sent in a chat
--   chat_reactions   one emoji per person per message
--   chat_requests    people of the same school asking to join a group
--   chat_reports     reported messages, with a copy of only the messages around them
--   chat_presence    when a person was last here
--   network_event_schools  schools that are interested in, or have asked to join, a joint event
--   network_posters        poster pictures for events
--
-- Only members can read a chat. People from one school can always chat. People from different
-- schools must be connected with each other first, and the database checks that on every message.
-- Conversations from the earlier Network chat are copied in; nothing is deleted.

create table if not exists chat_threads (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct', 'group', 'channel')),
  title text check (char_length(title) <= 60),
  about text check (char_length(about) <= 300),
  institution_id uuid not null references institutions(id) on delete cascade, -- the school it was started at
  created_by uuid references users(id) on delete set null,
  department_id uuid unique references departments(id) on delete cascade,
  -- The two people of a one-to-one chat, in a fixed order, so there is only ever one.
  direct_key text unique,
  open_to_ask boolean not null default false,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  check ((kind = 'direct') = (direct_key is not null))
);
create index if not exists chat_threads_inst_idx on chat_threads(institution_id) where open_to_ask;

create table if not exists chat_members (
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  last_delivered_at timestamptz,
  last_read_at timestamptz,
  typing_at timestamptz,
  muted boolean not null default false,
  primary key (thread_id, user_id)
);
create index if not exists chat_members_user_idx on chat_members(user_id, institution_id);

create table if not exists chat_files (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  name text not null check (char_length(name) between 1 and 120),
  mime text not null,
  size int not null check (size between 1 and 3200000),
  data text not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_files_thread_idx on chat_files(thread_id);

create table if not exists chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  kind text not null default 'text' check (kind in ('text', 'note')), -- note: "Grace added Rose"
  body text not null default '' check (char_length(body) <= 4000),
  reply_to uuid references chat_messages(id) on delete set null,
  file_id uuid references chat_files(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  edited_at timestamptz,
  deleted_at timestamptz,
  changed_at timestamptz not null default clock_timestamp()
);
create index if not exists chat_messages_thread_idx on chat_messages(thread_id, created_at desc);
create index if not exists chat_messages_changed_idx on chat_messages(thread_id, changed_at);

create table if not exists chat_reactions (
  message_id uuid not null references chat_messages(id) on delete cascade,
  thread_id uuid not null references chat_threads(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  emoji text not null check (char_length(emoji) <= 16),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index if not exists chat_reactions_thread_idx on chat_reactions(thread_id);

create table if not exists chat_requests (
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (thread_id, user_id)
);

create table if not exists chat_reports (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid references chat_threads(id) on delete set null,
  message_id uuid references chat_messages(id) on delete set null,
  institution_id uuid not null references institutions(id) on delete cascade, -- the reporter's school: its leaders review it
  reported_by uuid references users(id) on delete set null,
  reason text not null check (reason in ('rude', 'harassment', 'learner_details', 'spam', 'other')),
  details text check (char_length(details) <= 500),
  copy jsonb not null default '[]', -- the reported message and the ten before it, nothing else
  status text not null default 'open' check (status in ('open', 'handled', 'removed')),
  handled_by uuid references users(id) on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists chat_reports_idx on chat_reports(institution_id, status);

create table if not exists chat_presence (
  user_id uuid primary key references users(id) on delete cascade,
  last_seen_at timestamptz not null default now()
);

-- ───── Questions the policies ask
create or replace function eduos_chat_role(thread uuid) returns text
language sql stable security definer set search_path from current as $$
  select m.role from chat_members m where m.thread_id = thread and m.user_id = app_user_id() and m.institution_id = app_institution_id()
$$;
create or replace function eduos_chat_started(thread uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from chat_threads t where t.id = thread and t.created_by = app_user_id() and t.institution_id = app_institution_id())
$$;
-- May the caller write here? A channel: admins only. One-to-one: colleagues, or connected people.
create or replace function eduos_chat_can_write(thread uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (
    select 1 from chat_threads t join chat_members me on me.thread_id = t.id and me.user_id = app_user_id() and me.institution_id = app_institution_id()
    where t.id = thread and case t.kind
      when 'channel' then me.role = 'admin'
      when 'direct' then exists (select 1 from chat_members o where o.thread_id = t.id and o.user_id <> me.user_id
                                  and (eduos_is_colleague(o.user_id) or eduos_people_connected(o.user_id, me.user_id)))
      else true end)
$$;
create or replace function eduos_chat_shares(other uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from chat_members a join chat_members b on b.thread_id = a.thread_id where a.user_id = app_user_id() and b.user_id = other)
$$;
-- A changed reaction counts as a changed message, so open chats pick it up.
create or replace function eduos_chat_touch() returns trigger
language plpgsql security definer set search_path from current as $$
begin
  update chat_messages set changed_at = clock_timestamp() where id = coalesce(new.message_id, old.message_id);
  return null;
end $$;
drop trigger if exists chat_reaction_touch on chat_reactions;
create trigger chat_reaction_touch after insert or update or delete on chat_reactions for each row execute function eduos_chat_touch();

-- ───── Joint events
alter table network_posts add column if not exists joint boolean not null default false;
alter table network_posts add column if not exists joint_name text check (char_length(joint_name) <= 120);
alter table network_posts add column if not exists school_limit int check (school_limit is null or school_limit between 2 and 500);
alter table network_posts add column if not exists apply_by date;
alter table network_posts add column if not exists poster_id uuid;

create table if not exists network_posters (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  data text not null check (char_length(data) <= 2800000),
  created_at timestamptz not null default now()
);
create table if not exists network_event_schools (
  post_id uuid not null references network_posts(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  status text not null check (status in ('interested', 'applied', 'accepted', 'declined')),
  learners int check (learners is null or learners between 0 and 5000), -- how many are coming, never who
  note text check (char_length(note) <= 300),
  asked_by uuid references users(id) on delete set null,
  answered_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (post_id, institution_id)
);
create or replace function eduos_hosts_event(post uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from network_posts p where p.id = post and p.institution_id = app_institution_id())
$$;

-- ───── Who may do what
do $$
declare t text;
declare p record;
begin
  foreach t in array array['chat_threads','chat_members','chat_files','chat_messages','chat_reactions','chat_requests','chat_reports','chat_presence','network_posters','network_event_schools'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    for p in select policyname from pg_policies where schemaname = current_schema() and tablename = t loop
      execute format('drop policy %I on %I', p.policyname, t);
    end loop;
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

create policy thread_read on chat_threads for select to app_user
  using (eduos_chat_role(id) is not null or (created_by = app_user_id() and institution_id = app_institution_id())
         or (open_to_ask and kind <> 'direct' and institution_id = app_institution_id()));
create policy thread_start on chat_threads for insert to app_user
  with check (institution_id = app_institution_id() and created_by = app_user_id() and department_id is null and eduos_is_colleague(app_user_id()));
create policy thread_touch on chat_threads for update to app_user using (eduos_chat_role(id) is not null) with check (eduos_chat_role(id) is not null);
grant select, insert, update (title, about, open_to_ask, last_message_at) on chat_threads to app_user;

create policy member_read on chat_members for select to app_user using (eduos_chat_role(thread_id) is not null or user_id = app_user_id());
create policy member_add on chat_members for insert to app_user
  with check ((eduos_chat_role(thread_id) = 'admin' or eduos_chat_started(thread_id))
              and (user_id = app_user_id() and institution_id = app_institution_id()
                   or (institution_id = app_institution_id() and eduos_is_colleague(user_id))
                   or (eduos_works_at(user_id, institution_id) and eduos_people_connected(user_id, app_user_id()))));
create policy member_change on chat_members for update to app_user
  using (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin')
  with check (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin');
create policy member_remove on chat_members for delete to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin');
grant select, insert, delete, update (role, last_delivered_at, last_read_at, typing_at, muted) on chat_members to app_user;
-- Reading times belong to the person; only an admin may change a role.
create or replace function eduos_chat_member_guard() returns trigger
language plpgsql set search_path from current as $$
begin
  if app_user_id() is null then return new; end if; -- the system itself
  if new.role is distinct from old.role and coalesce(eduos_chat_role(old.thread_id), '') <> 'admin' then raise exception 'Only an admin can change who is an admin'; end if;
  if old.user_id <> app_user_id() and (new.last_read_at, new.last_delivered_at, new.typing_at, new.muted) is distinct from (old.last_read_at, old.last_delivered_at, old.typing_at, old.muted)
    then raise exception 'Not yours to change'; end if;
  return new;
end $$;
drop trigger if exists chat_member_guard on chat_members;
create trigger chat_member_guard before update on chat_members for each row execute function eduos_chat_member_guard();

create policy file_read on chat_files for select to app_user using (eduos_chat_role(thread_id) is not null);
create policy file_add on chat_files for insert to app_user with check (institution_id = app_institution_id() and user_id = app_user_id() and eduos_chat_can_write(thread_id));
create policy file_remove on chat_files for delete to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin');
grant select, insert, delete on chat_files to app_user;

create policy message_read on chat_messages for select to app_user using (eduos_chat_role(thread_id) is not null);
create policy message_send on chat_messages for insert to app_user
  with check (institution_id = app_institution_id() and user_id = app_user_id() and (eduos_chat_can_write(thread_id) or (kind = 'note' and eduos_chat_role(thread_id) is not null)));
create policy message_change on chat_messages for update to app_user
  using (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin') with check (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin');
grant select, insert, update (body, file_id, edited_at, deleted_at, changed_at) on chat_messages to app_user;

create policy reaction_read on chat_reactions for select to app_user using (eduos_chat_role(thread_id) is not null);
create policy reaction_own on chat_reactions to app_user using (user_id = app_user_id())
  with check (user_id = app_user_id() and eduos_chat_role(thread_id) is not null and exists (select 1 from chat_messages m where m.id = message_id and m.thread_id = chat_reactions.thread_id));
grant select, insert, update, delete on chat_reactions to app_user;

create policy request_read on chat_requests for select to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin');
create policy request_ask on chat_requests for insert to app_user
  with check (user_id = app_user_id() and institution_id = app_institution_id()
              and exists (select 1 from chat_threads t where t.id = thread_id and t.open_to_ask and t.institution_id = app_institution_id()));
create policy request_remove on chat_requests for delete to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = 'admin');
grant select, insert, delete on chat_requests to app_user;

create policy report_read on chat_reports for select to app_user using (institution_id = app_institution_id());
create policy report_send on chat_reports for insert to app_user with check (institution_id = app_institution_id() and reported_by = app_user_id() and eduos_chat_role(thread_id) is not null);
create policy report_answer on chat_reports for update to app_user using (institution_id = app_institution_id()) with check (institution_id = app_institution_id());
grant select, insert, update (status, handled_by, handled_at) on chat_reports to app_user;

create policy presence_read on chat_presence for select to app_user
  using (user_id = app_user_id() or eduos_is_colleague(user_id) or eduos_people_connected(user_id, app_user_id()) or eduos_chat_shares(user_id));
create policy presence_own on chat_presence to app_user using (user_id = app_user_id()) with check (user_id = app_user_id());
grant select, insert, update on chat_presence to app_user;

-- A poster is visible wherever its event is visible (the posts' own rules apply inside).
create policy poster_read on network_posters for select to app_user
  using (institution_id = app_institution_id() or exists (select 1 from network_posts p where p.poster_id = network_posters.id));
create policy poster_add on network_posters for insert to app_user with check (institution_id = app_institution_id() and created_by = app_user_id());
create policy poster_remove on network_posters for delete to app_user using (institution_id = app_institution_id());
grant select, insert, delete on network_posters to app_user;

create policy joining_read on network_event_schools for select to app_user
  using (institution_id = app_institution_id() or status = 'accepted' or eduos_hosts_event(post_id));
create policy joining_ask on network_event_schools for insert to app_user
  with check (institution_id = app_institution_id() and asked_by = app_user_id() and status in ('interested', 'applied') and eduos_network_listed(app_institution_id())
              and exists (select 1 from network_posts p where p.id = post_id and p.joint and p.institution_id <> app_institution_id()));
create policy joining_change on network_event_schools for update to app_user
  using (institution_id = app_institution_id() or eduos_hosts_event(post_id))
  with check ((institution_id = app_institution_id() and status in ('interested', 'applied')) or eduos_hosts_event(post_id)); -- only the host can accept
create policy joining_remove on network_event_schools for delete to app_user using (institution_id = app_institution_id());
grant select, insert, delete, update (status, learners, note, asked_by, answered_by, updated_at) on network_event_schools to app_user;

grant execute on function eduos_chat_role(uuid), eduos_chat_started(uuid), eduos_chat_can_write(uuid), eduos_chat_shares(uuid), eduos_hosts_event(uuid) to app_user;

-- ───── Bring the earlier Network conversations along
insert into chat_threads (id, kind, title, institution_id, created_by, direct_key, created_at, last_message_at)
  select distinct on (coalesce(k.key, t.id::text)) t.id, t.kind, left(t.title, 60), t.created_by_institution_id, t.created_by, k.key, t.created_at, t.last_message_at
  from network_threads t
  left join lateral (select string_agg(m.user_id::text, ':' order by m.user_id::text) as key from network_thread_members m where m.thread_id = t.id having count(*) = 2) k on t.kind = 'direct'
  where t.status in ('active', 'request') and (t.kind = 'group' or k.key is not null)
  order by coalesce(k.key, t.id::text), t.last_message_at desc
  on conflict do nothing;
insert into chat_members (thread_id, institution_id, user_id, role, joined_at, last_delivered_at, last_read_at)
  select distinct on (m.thread_id, m.user_id) m.thread_id, m.institution_id, m.user_id, case when t.kind = 'group' and m.user_id = t.created_by then 'admin' else 'member' end, m.joined_at, m.last_read_at, m.last_read_at
  from network_thread_members m join chat_threads t on t.id = m.thread_id order by m.thread_id, m.user_id, m.joined_at on conflict do nothing;
insert into chat_messages (id, thread_id, institution_id, user_id, body, created_at, changed_at)
  select m.id, m.thread_id, m.institution_id, m.author_user_id, m.body, m.created_at, m.created_at from network_messages m join chat_threads t on t.id = m.thread_id on conflict do nothing;
-- Two people who were already talking count as connected, so their chat stays open.
insert into people_connections (from_user_id, from_institution_id, to_user_id, to_institution_id, status, answered_at)
  select a.user_id, a.institution_id, b.user_id, b.institution_id, 'accepted', now()
  from network_threads o join chat_threads t on t.id = o.id and t.kind = 'direct' and o.status = 'active'
  join chat_members a on a.thread_id = t.id and a.user_id = t.created_by join chat_members b on b.thread_id = t.id and b.user_id <> a.user_id
  where a.institution_id <> b.institution_id on conflict do nothing;
