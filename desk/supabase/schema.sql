-- The Desk: database for the discussion under each market brief.
-- Paste this whole file into Supabase, SQL Editor, New query, and run it once.

-- ── Tables ──

create table if not exists public.profiles (
  id           uuid primary key references auth.users on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  role         text check (char_length(role) <= 80),
  firm         text check (char_length(firm) <= 80),
  category     text check (category in ('Fund manager','Financial adviser','Allocator or LP','Analyst or researcher','Founder','Student','Other')),
  avatar_url   text,
  is_banned    boolean not null default false,
  created_at   timestamptz not null default now()
);

create table if not exists public.comments (
  id          bigint generated always as identity primary key,
  brief_slug  text not null check (brief_slug ~ '^\d{4}-\d{2}-\d{2}$'),
  parent_id   bigint references public.comments on delete cascade,
  author_id   uuid not null default auth.uid() references public.profiles on delete cascade,
  body        text not null check (char_length(body) between 1 and 4000),
  asset_class text check (asset_class in ('Rates','Equities','Credit','FX','Commodities','Private markets','Multi asset','Macro')),
  story       smallint check (story between 1 and 20),
  kind        text not null default 'comment' check (kind in ('comment','question')),
  status      text not null default 'visible' check (status in ('visible','hidden')),
  created_at  timestamptz not null default now()
);
create index if not exists comments_brief_idx on public.comments (brief_slug, created_at desc);

create table if not exists public.votes (
  comment_id bigint not null references public.comments on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);

create table if not exists public.reports (
  id         bigint generated always as identity primary key,
  comment_id bigint not null references public.comments on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  unique (comment_id, user_id)
);

-- ── Column level permissions: visitors can never set status, is_banned or someone else's id ──

revoke all on public.profiles, public.comments, public.votes, public.reports from anon, authenticated;

grant select on public.profiles, public.comments, public.votes to anon, authenticated;
grant insert (id, display_name, role, firm, category, avatar_url) on public.profiles to authenticated;
grant update (display_name, role, firm, category, avatar_url) on public.profiles to authenticated;
grant insert (brief_slug, parent_id, body, asset_class, story, kind) on public.comments to authenticated;
grant delete on public.comments to authenticated;
grant insert (comment_id) on public.votes to authenticated;
grant delete on public.votes to authenticated;
grant insert (comment_id) on public.reports to authenticated;

-- ── Row level security ──

alter table public.profiles enable row level security;
alter table public.comments enable row level security;
alter table public.votes    enable row level security;
alter table public.reports  enable row level security;

create or replace function public.is_banned() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_banned from public.profiles where id = auth.uid()), false)
$$;

create policy "profiles readable" on public.profiles for select using (true);
create policy "own profile insert" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "own profile update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "visible comments readable" on public.comments for select using (status = 'visible');
create policy "members post" on public.comments for insert to authenticated
  with check (author_id = auth.uid() and not public.is_banned());
create policy "own comment delete" on public.comments for delete to authenticated using (author_id = auth.uid());

create policy "votes readable" on public.votes for select using (true);
create policy "own vote" on public.votes for insert to authenticated with check (user_id = auth.uid() and not public.is_banned());
create policy "own unvote" on public.votes for delete to authenticated using (user_id = auth.uid());

create policy "members report" on public.reports for insert to authenticated with check (user_id = auth.uid());

-- ── Spam guard: at most 10 comments per member per hour, replies only one level deep ──

create or replace function public.comment_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.comments
      where author_id = new.author_id and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'You have posted a lot in the last hour. Please try again later.';
  end if;
  if new.parent_id is not null and exists (
      select 1 from public.comments where id = new.parent_id and parent_id is not null) then
    raise exception 'Replies can only be one level deep.';
  end if;
  if new.parent_id is not null and not exists (
      select 1 from public.comments where id = new.parent_id and brief_slug = new.brief_slug) then
    raise exception 'Reply does not match its brief.';
  end if;
  return new;
end $$;

drop trigger if exists comment_guard on public.comments;
create trigger comment_guard before insert on public.comments
  for each row execute function public.comment_guard();

-- ── Moderation view for you (dashboard only, not exposed to visitors) ──

create or replace view public.moderation_queue with (security_invoker = true) as
  select c.id, c.brief_slug, c.status, c.created_at, p.display_name, p.role, p.firm,
         c.body, (select count(*) from public.reports r where r.comment_id = c.id) as reports
  from public.comments c join public.profiles p on p.id = c.author_id
  order by reports desc, c.created_at desc;
revoke all on public.moderation_queue from anon, authenticated;
