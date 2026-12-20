# Margins

A shared ebook library and reader for two. Free public-domain books from Project Gutenberg, plus your own DRM-free EPUBs. Each of you keeps your own page and highlights, and you can see each other's progress and notes.

## Setup (once)
1. Create a Supabase project and run `supabase/schema.sql` in its SQL editor.
2. Deploy the edge function: `supabase functions deploy import-gutenberg`.
3. Put the project URL and publishable key in `config.js`.
4. Both of you create accounts in the app, then turn off sign-ups in Supabase (Authentication > Providers > Email).
