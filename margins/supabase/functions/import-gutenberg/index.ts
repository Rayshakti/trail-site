// Downloads a public-domain EPUB from Project Gutenberg into the shared library.
// Browsers can't fetch gutenberg.org files directly (no CORS), so this runs server-side.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const auth = req.headers.get("Authorization") ?? "";
    const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: auth } },
    });
    const { data: { user: me } } = await user.auth.getUser();
    if (!me) return json({ error: "Not signed in" }, 401);

    const { id } = await req.json();
    const gid = Number(id);
    if (!Number.isInteger(gid) || gid <= 0) return json({ error: "Bad book id" }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: existing } = await admin.from("books").select("id").eq("gutenberg_id", gid).maybeSingle();
    if (existing) return json({ id: existing.id, already: true });

    const meta = await (await fetch(`https://gutendex.com/books/${gid}`)).json();
    const epubUrl = meta.formats?.["application/epub+zip"] ?? `https://www.gutenberg.org/ebooks/${gid}.epub3.images`;
    const res = await fetch(epubUrl, { redirect: "follow" });
    if (!res.ok) return json({ error: "Could not download from Gutenberg" }, 502);
    const bytes = new Uint8Array(await res.arrayBuffer());

    const path = `gutenberg/${gid}.epub`;
    const up = await admin.storage.from("books").upload(path, bytes, { contentType: "application/epub+zip", upsert: true });
    if (up.error) return json({ error: up.error.message }, 500);

    const author = (meta.authors?.[0]?.name ?? "").split(", ").reverse().join(" ");
    const { data, error } = await admin.from("books").insert({
      title: meta.title ?? `Gutenberg #${gid}`,
      author,
      cover_url: meta.formats?.["image/jpeg"] ?? null,
      file_path: path,
      source: "gutenberg",
      gutenberg_id: gid,
      added_by: me.id,
    }).select("id").single();
    if (error) return json({ error: error.message }, 500);
    return json({ id: data.id });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
