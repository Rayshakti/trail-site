-- Margins database setup. Run once in the Supabase SQL editor (or via migration).
-- Everyone who can log in shares one library. Turn OFF public sign-ups in
-- Supabase (Authentication > Providers > Email) after you both have accounts.

create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null default 'Reader'
);

create table if not exists public.books (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  author text,
  cover_url text,
  file_path text not null,          -- path inside the "books" storage bucket
  source text not null default 'upload', -- 'upload' | 'gutenberg'
  gutenberg_id int unique,
  added_by uuid references auth.users default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists public.progress (
  user_id uuid references auth.users on delete cascade default auth.uid(),
  book_id uuid references public.books on delete cascade,
  cfi text,
  percent real not null default 0,
  shelf text not null default 'reading', -- reading | want | finished
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id)
);

create table if not exists public.highlights (
  id uuid primary key default gen_random_uuid(),
  book_id uuid references public.books on delete cascade,
  user_id uuid references auth.users on delete cascade default auth.uid(),
  cfi_range text not null,
  text text not null,
  note text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.books enable row level security;
alter table public.progress enable row level security;
alter table public.highlights enable row level security;

-- Shared library: any signed-in reader can see everything; you only edit your own rows.
create policy "read profiles" on public.profiles for select to authenticated using (true);
create policy "own profile" on public.profiles for all to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "read books" on public.books for select to authenticated using (true);
create policy "add books" on public.books for insert to authenticated with check (added_by = auth.uid());
create policy "delete own books" on public.books for delete to authenticated using (added_by = auth.uid());

create policy "read progress" on public.progress for select to authenticated using (true);
create policy "own progress" on public.progress for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "read highlights" on public.highlights for select to authenticated using (true);
create policy "own highlights" on public.highlights for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Private storage bucket for the book files.
insert into storage.buckets (id, name, public) values ('books', 'books', false)
on conflict (id) do nothing;

create policy "read book files" on storage.objects for select to authenticated using (bucket_id = 'books');
create policy "upload book files" on storage.objects for insert to authenticated with check (bucket_id = 'books');
