-- הריצו את כל הקובץ ב-Supabase > SQL Editor
create extension if not exists pgcrypto;

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  join_code text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member',
  created_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table if not exists public.shopping_lists (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.shopping_items (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.shopping_lists(id) on delete cascade,
  name text not null,
  quantity text not null default '1',
  status text not null default 'needed' check (status in ('needed','out','skip','bought')),
  image_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.make_join_code()
returns text language sql volatile as $$
  select upper(substr(encode(gen_random_bytes(8), 'hex'), 1, 8));
$$;

create or replace function public.create_household(p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_code text;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if exists(select 1 from household_members where user_id = auth.uid()) then
    raise exception 'User already belongs to a household';
  end if;
  loop
    v_code := make_join_code();
    exit when not exists(select 1 from households where join_code = v_code);
  end loop;
  insert into households(name, join_code, created_by) values(coalesce(nullif(trim(p_name),''),'הבית שלנו'), v_code, auth.uid()) returning id into v_id;
  insert into household_members(household_id, user_id, role) values(v_id, auth.uid(), 'owner');
  insert into shopping_lists(household_id, name) values(v_id, 'קניות בסופר');
  return v_id;
end;
$$;

grant execute on function public.create_household(text) to authenticated;

create or replace function public.join_household_by_code(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if exists(select 1 from household_members where user_id = auth.uid()) then
    raise exception 'User already belongs to a household';
  end if;
  select id into v_id from households where join_code = upper(trim(p_code));
  if v_id is null then raise exception 'קוד הצטרפות לא נמצא'; end if;
  insert into household_members(household_id, user_id, role) values(v_id, auth.uid(), 'member') on conflict do nothing;
  return v_id;
end;
$$;

grant execute on function public.join_household_by_code(text) to authenticated;

create or replace function public.get_my_household()
returns table(household_id uuid, name text, join_code text, role text)
language sql
security definer
set search_path = public
as $$
  select h.id, h.name, h.join_code, hm.role
  from household_members hm join households h on h.id = hm.household_id
  where hm.user_id = auth.uid()
  limit 1;
$$;

grant execute on function public.get_my_household() to authenticated;

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.shopping_lists enable row level security;
alter table public.shopping_items enable row level security;

create policy "members can read household" on public.households for select to authenticated
using (exists(select 1 from household_members hm where hm.household_id = id and hm.user_id = auth.uid()));

create policy "members can read memberships" on public.household_members for select to authenticated
using (user_id = auth.uid() or exists(select 1 from household_members mine where mine.household_id = household_id and mine.user_id = auth.uid()));

create policy "members can manage lists" on public.shopping_lists for all to authenticated
using (exists(select 1 from household_members hm where hm.household_id = shopping_lists.household_id and hm.user_id = auth.uid()))
with check (exists(select 1 from household_members hm where hm.household_id = shopping_lists.household_id and hm.user_id = auth.uid()));

create policy "members can manage items" on public.shopping_items for all to authenticated
using (exists(
  select 1 from shopping_lists sl join household_members hm on hm.household_id = sl.household_id
  where sl.id = shopping_items.list_id and hm.user_id = auth.uid()
))
with check (exists(
  select 1 from shopping_lists sl join household_members hm on hm.household_id = sl.household_id
  where sl.id = shopping_items.list_id and hm.user_id = auth.uid()
));

-- Storage bucket לתמונות
insert into storage.buckets (id, name, public) values ('product-images','product-images',false)
on conflict (id) do nothing;

create policy "members can upload product images" on storage.objects for insert to authenticated
with check (
  bucket_id = 'product-images'
  and exists(select 1 from household_members hm where hm.household_id::text = (storage.foldername(name))[1] and hm.user_id = auth.uid())
);

create policy "members can read product images" on storage.objects for select to authenticated
using (
  bucket_id = 'product-images'
  and exists(select 1 from household_members hm where hm.household_id::text = (storage.foldername(name))[1] and hm.user_id = auth.uid())
);

create policy "members can delete product images" on storage.objects for delete to authenticated
using (
  bucket_id = 'product-images'
  and exists(select 1 from household_members hm where hm.household_id::text = (storage.foldername(name))[1] and hm.user_id = auth.uid())
);

-- Realtime
alter publication supabase_realtime add table public.shopping_lists;
alter publication supabase_realtime add table public.shopping_items;
