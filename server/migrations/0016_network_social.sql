-- EduOS Network 2.0: the social layer between schools.
--
--   network_people          staff who opt in to being contacted by other schools
--   network_follows         one-way follow (school → school), instant
--   network_posts           updates, events, achievements, resources and questions,
--                           posted AS a school by one of its leaders
--   network_reactions       👏 ❤️ 💡 (one per person per post)
--   network_comments        comments with one level of replies
--   network_rsvps           going / interested for event posts
--   network_reports         reported posts, comments or conversations (moderation queue)
--   network_threads         direct and group conversations between schools
--   network_thread_members  who is in a conversation (institution + user) and what they have read
--   network_messages        chat messages
--   network_notifications   in-app activity for a school (or one person at it)
--   network_seen            when a person last opened their notifications
--
-- These are cross-school tables, so they cannot use the standard tenant_isolation policy
-- (see 0005 eduos_protect_tenant_tables). Every policy below is written by hand:
--   * a school only reads posts visible to it: its own, or posts from listed schools while it
--     is listed itself, limited to connected schools when the author chose "connections";
--   * a school that is not listed (Lakeview by default) sees nothing of other schools and
--     nobody sees its content;
--   * only members can read a conversation, its members and its messages;
--   * every insert is pinned to the caller's own institution and user, so nobody can post,
--     react, comment or message as another school or person.
-- Helper functions are SECURITY DEFINER so they can look at consent and membership rows
-- the caller cannot read directly; each answers a yes/no question and returns no data.

alter table network_profiles add column if not exists cover_url text check (cover_url is null or cover_url ~ '^https://');

-- ───── Helpers
create or replace function eduos_network_listed(inst uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select coalesce((select np.listed from network_profiles np join institutions i on i.id = np.institution_id
                   where np.institution_id = inst and i.status = 'active'), false)
$$;

create or replace function eduos_network_connected(a uuid, b uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from network_connections nc where nc.status = 'accepted'
                 and ((nc.from_institution_id = a and nc.to_institution_id = b) or (nc.from_institution_id = b and nc.to_institution_id = a)))
$$;

-- Can the caller's school see content authored by `author` with visibility `vis`?
create or replace function eduos_network_can_see(author uuid, vis text) returns boolean
language sql stable security definer set search_path from current as $$
  select author = app_institution_id()
      or (eduos_network_listed(app_institution_id()) and eduos_network_listed(author)
          and (vis = 'network' or eduos_network_connected(author, app_institution_id())))
$$;

-- ───── People open to contact
create table network_people (
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  title text check (char_length(title) <= 80),
  bio text check (char_length(bio) <= 280),
  open_to_chat boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (institution_id, user_id)
);
alter table network_people enable row level security;
alter table network_people force row level security;
create policy people_read on network_people for select to app_user
  using (institution_id = app_institution_id() or (eduos_network_listed(app_institution_id()) and eduos_network_listed(institution_id)));
create policy people_self_write on network_people for insert to app_user
  with check (institution_id = app_institution_id() and user_id = app_user_id());
create policy people_self_update on network_people for update to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id())
  with check (institution_id = app_institution_id() and user_id = app_user_id());
create policy people_self_delete on network_people for delete to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id());
grant select, insert, update, delete on network_people to app_user;

-- ───── Follows
create table network_follows (
  follower_institution_id uuid not null references institutions(id) on delete cascade,
  followed_institution_id uuid not null references institutions(id) on delete cascade,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  primary key (follower_institution_id, followed_institution_id),
  check (follower_institution_id <> followed_institution_id)
);
create index network_follows_followed_idx on network_follows(followed_institution_id);
alter table network_follows enable row level security;
alter table network_follows force row level security;
create policy follow_party_read on network_follows for select to app_user
  using (follower_institution_id = app_institution_id() or followed_institution_id = app_institution_id());
create policy follow_insert on network_follows for insert to app_user
  with check (follower_institution_id = app_institution_id() and created_by = app_user_id()
              and eduos_network_listed(app_institution_id()) and eduos_network_listed(followed_institution_id));
create policy follow_delete on network_follows for delete to app_user
  using (follower_institution_id = app_institution_id());
grant select, insert, delete on network_follows to app_user;

-- ───── Posts
create table network_posts (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  author_user_id uuid not null references users(id),
  kind text not null check (kind in ('update','event','achievement','resource','question')),
  body text not null check (char_length(body) between 1 and 3000),
  title text check (char_length(title) <= 140),
  link_url text check (link_url is null or link_url ~ '^https?://'),
  cover_url text check (cover_url is null or cover_url ~ '^https://'),
  tags text[] not null default '{}',
  visibility text not null default 'network' check (visibility in ('network','connections')),
  -- Events
  starts_at timestamptz,
  ends_at timestamptz,
  location text check (char_length(location) <= 200),
  online_url text check (online_url is null or online_url ~ '^https://'),
  capacity int check (capacity is null or capacity between 1 and 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  check (kind <> 'event' or starts_at is not null),
  check (ends_at is null or starts_at is null or ends_at >= starts_at),
  check (cardinality(tags) <= 6)
);
create index network_posts_created_idx on network_posts(created_at desc);
create index network_posts_inst_idx on network_posts(institution_id, created_at desc);
create index network_posts_events_idx on network_posts(starts_at) where kind = 'event';
alter table network_posts enable row level security;
alter table network_posts force row level security;
create policy post_read on network_posts for select to app_user
  using (eduos_network_can_see(institution_id, visibility));
create policy post_insert on network_posts for insert to app_user
  with check (institution_id = app_institution_id() and author_user_id = app_user_id() and eduos_network_listed(app_institution_id()));
create policy post_update on network_posts for update to app_user
  using (institution_id = app_institution_id()) with check (institution_id = app_institution_id());
create policy post_delete on network_posts for delete to app_user
  using (institution_id = app_institution_id());
grant select, insert, update, delete on network_posts to app_user;

-- ───── Reactions
create table network_reactions (
  post_id uuid not null references network_posts(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  emoji text not null check (emoji in ('clap','heart','idea')),
  created_at timestamptz not null default now(),
  primary key (post_id, institution_id, user_id)
);
alter table network_reactions enable row level security;
alter table network_reactions force row level security;
-- The sub-select on network_posts runs under the caller's own post_read policy.
create policy reaction_read on network_reactions for select to app_user
  using (exists (select 1 from network_posts p where p.id = post_id));
create policy reaction_insert on network_reactions for insert to app_user
  with check (institution_id = app_institution_id() and user_id = app_user_id() and exists (select 1 from network_posts p where p.id = post_id));
create policy reaction_update on network_reactions for update to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id())
  with check (institution_id = app_institution_id() and user_id = app_user_id());
create policy reaction_delete on network_reactions for delete to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id());
grant select, insert, update, delete on network_reactions to app_user;

-- ───── Comments (one level of replies)
create table network_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references network_posts(id) on delete cascade,
  parent_id uuid references network_comments(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  author_user_id uuid not null references users(id),
  body text not null check (char_length(body) between 1 and 1500),
  created_at timestamptz not null default now()
);
create index network_comments_post_idx on network_comments(post_id, created_at);
alter table network_comments enable row level security;
alter table network_comments force row level security;
create policy comment_read on network_comments for select to app_user
  using (exists (select 1 from network_posts p where p.id = post_id));
create policy comment_insert on network_comments for insert to app_user
  with check (institution_id = app_institution_id() and author_user_id = app_user_id() and exists (select 1 from network_posts p where p.id = post_id));
-- A school removes its own comments, or any comment on its own posts (moderation).
create policy comment_delete on network_comments for delete to app_user
  using (institution_id = app_institution_id()
         or exists (select 1 from network_posts p where p.id = post_id and p.institution_id = app_institution_id()));
grant select, insert, delete on network_comments to app_user;

-- ───── Event RSVPs: each school sees its own; the hosting school sees everyone's.
create table network_rsvps (
  post_id uuid not null references network_posts(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  status text not null check (status in ('going','interested')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (post_id, institution_id, user_id)
);
alter table network_rsvps enable row level security;
alter table network_rsvps force row level security;
create policy rsvp_read on network_rsvps for select to app_user
  using (institution_id = app_institution_id()
         or exists (select 1 from network_posts p where p.id = post_id and p.institution_id = app_institution_id()));
create policy rsvp_insert on network_rsvps for insert to app_user
  with check (institution_id = app_institution_id() and user_id = app_user_id()
              and exists (select 1 from network_posts p where p.id = post_id and p.kind = 'event'));
create policy rsvp_update on network_rsvps for update to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id())
  with check (institution_id = app_institution_id() and user_id = app_user_id());
create policy rsvp_delete on network_rsvps for delete to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id());
grant select, insert, update, delete on network_rsvps to app_user;

-- Head counts for events the caller can see (counts only, never who).
create or replace function eduos_network_rsvp_counts(ids uuid[])
returns table (post_id uuid, going int, interested int)
language sql stable security definer set search_path from current as $$
  select r.post_id, count(*) filter (where r.status = 'going')::int, count(*) filter (where r.status = 'interested')::int
  from network_rsvps r join network_posts p on p.id = r.post_id
  where r.post_id = any(ids) and eduos_network_can_see(p.institution_id, p.visibility)
  group by r.post_id
$$;

-- ───── Conversations
create table network_threads (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct','group')),
  title text check (char_length(title) <= 80),
  status text not null default 'active' check (status in ('request','active','declined','blocked')),
  created_by_institution_id uuid not null references institutions(id) on delete cascade,
  created_by uuid not null references users(id),
  blocked_by_institution_id uuid references institutions(id) on delete set null,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
create table network_thread_members (
  thread_id uuid not null references network_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  last_read_at timestamptz,
  joined_at timestamptz not null default now(),
  primary key (thread_id, institution_id, user_id)
);
create index network_thread_members_user_idx on network_thread_members(institution_id, user_id);
create table network_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references network_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  author_user_id uuid not null references users(id),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index network_messages_thread_idx on network_messages(thread_id, created_at);

create or replace function eduos_network_is_member(thread uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from network_thread_members m
                 where m.thread_id = thread and m.institution_id = app_institution_id() and m.user_id = app_user_id())
$$;
create or replace function eduos_network_thread_owned(thread uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from network_threads t
                 where t.id = thread and t.created_by = app_user_id() and t.created_by_institution_id = app_institution_id())
$$;

alter table network_threads enable row level security;
alter table network_threads force row level security;
create policy thread_read on network_threads for select to app_user
  using (eduos_network_is_member(id) or (created_by = app_user_id() and created_by_institution_id = app_institution_id()));
create policy thread_insert on network_threads for insert to app_user
  with check (created_by_institution_id = app_institution_id() and created_by = app_user_id() and eduos_network_listed(app_institution_id()));
create policy thread_update on network_threads for update to app_user
  using (eduos_network_is_member(id)) with check (eduos_network_is_member(id));
grant select, insert, update (status, title, blocked_by_institution_id, last_message_at) on network_threads to app_user;

alter table network_thread_members enable row level security;
alter table network_thread_members force row level security;
create policy member_read on network_thread_members for select to app_user
  using (eduos_network_is_member(thread_id));
-- The creator adds the first members; afterwards members may add others (the API checks who).
create policy member_insert on network_thread_members for insert to app_user
  with check (eduos_network_thread_owned(thread_id) or eduos_network_is_member(thread_id));
create policy member_update on network_thread_members for update to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id())
  with check (institution_id = app_institution_id() and user_id = app_user_id());
create policy member_leave on network_thread_members for delete to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id());
grant select, insert, update (last_read_at), delete on network_thread_members to app_user;

alter table network_messages enable row level security;
alter table network_messages force row level security;
create policy message_read on network_messages for select to app_user
  using (eduos_network_is_member(thread_id));
create policy message_insert on network_messages for insert to app_user
  with check (institution_id = app_institution_id() and author_user_id = app_user_id() and eduos_network_is_member(thread_id));
grant select, insert on network_messages to app_user;

-- ───── Reports (posts, comments, conversations)
create table network_reports (
  id uuid primary key default gen_random_uuid(),
  post_id uuid references network_posts(id) on delete cascade,
  comment_id uuid references network_comments(id) on delete cascade,
  thread_id uuid references network_threads(id) on delete cascade,
  -- The school whose leaders moderate this report (the author school), if any.
  target_institution_id uuid references institutions(id) on delete cascade,
  reporter_institution_id uuid not null references institutions(id) on delete cascade,
  reporter_user_id uuid not null references users(id),
  reason text not null check (reason in ('spam','inappropriate','misleading','harassment','other')),
  details text check (char_length(details) <= 500),
  status text not null default 'open' check (status in ('open','dismissed','removed')),
  resolved_by uuid references users(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  check (num_nonnulls(post_id, thread_id) = 1)
);
alter table network_reports enable row level security;
alter table network_reports force row level security;
create policy report_read on network_reports for select to app_user
  using (reporter_institution_id = app_institution_id() or target_institution_id = app_institution_id());
create policy report_insert on network_reports for insert to app_user
  with check (reporter_institution_id = app_institution_id() and reporter_user_id = app_user_id()
              and (post_id is null or exists (select 1 from network_posts p where p.id = post_id and p.institution_id = target_institution_id))
              and (thread_id is null or (eduos_network_is_member(thread_id) and target_institution_id is null)));
create policy report_resolve on network_reports for update to app_user
  using (target_institution_id = app_institution_id()) with check (target_institution_id = app_institution_id());
grant select, insert, update (status, resolved_by, resolved_at) on network_reports to app_user;

-- ───── Notifications: written by the acting school, read by the receiving school.
create table network_notifications (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete cascade, -- null: everyone at the school who uses the network
  actor_institution_id uuid not null references institutions(id) on delete cascade,
  actor_user_id uuid not null references users(id),
  kind text not null check (kind in ('connection_request','connection_accepted','reaction','comment','rsvp','follow','message_request','report')),
  post_id uuid references network_posts(id) on delete cascade,
  thread_id uuid references network_threads(id) on delete cascade,
  text text not null check (char_length(text) <= 300),
  created_at timestamptz not null default now()
);
create index network_notifications_inst_idx on network_notifications(institution_id, created_at desc);
alter table network_notifications enable row level security;
alter table network_notifications force row level security;
create policy notification_read on network_notifications for select to app_user
  using (institution_id = app_institution_id() and (user_id is null or user_id = app_user_id()));
create policy notification_insert on network_notifications for insert to app_user
  with check (actor_institution_id = app_institution_id() and actor_user_id = app_user_id()
              and institution_id <> app_institution_id() and eduos_network_listed(institution_id));
grant select, insert on network_notifications to app_user;

create table network_seen (
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  notifications_seen_at timestamptz not null default now(),
  primary key (institution_id, user_id)
);
alter table network_seen enable row level security;
alter table network_seen force row level security;
create policy seen_self on network_seen to app_user
  using (institution_id = app_institution_id() and user_id = app_user_id())
  with check (institution_id = app_institution_id() and user_id = app_user_id());
grant select, insert, update on network_seen to app_user;

grant execute on function eduos_network_listed(uuid) to app_user;
grant execute on function eduos_network_connected(uuid, uuid) to app_user;
grant execute on function eduos_network_can_see(uuid, text) to app_user;
grant execute on function eduos_network_rsvp_counts(uuid[]) to app_user;
grant execute on function eduos_network_is_member(uuid) to app_user;
grant execute on function eduos_network_thread_owned(uuid) to app_user;

do $$
declare t text;
begin
  foreach t in array array['network_people','network_follows','network_posts','network_reactions','network_comments','network_rsvps',
                           'network_threads','network_thread_members','network_messages','network_reports','network_notifications','network_seen']
  loop
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

