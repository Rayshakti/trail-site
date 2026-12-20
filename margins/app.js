// Margins: a shared ebook library and reader for two.
const cfg = window.MARGINS_CONFIG;
const sb = supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let me = null;
let profiles = {};
let shelfFilter = "all";
let rendition = null, book = null, current = null, saveTimer = null, pendingSel = null;
const prefs = JSON.parse(localStorage.getItem("margins-prefs") || '{"font":100,"theme":"light"}');

function show(id) {
  for (const s of ["auth", "library", "reader"]) $(s).classList.toggle("hidden", s !== id);
}

// ---------- Auth ----------
async function boot() {
  if (cfg.supabaseUrl.includes("YOUR-PROJECT")) {
    show("auth");
    $("auth-msg").textContent = "Setup needed: add your Supabase URL and key to config.js.";
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  session ? enter(session.user) : show("auth");
}

$("auth-form").onsubmit = async (e) => {
  e.preventDefault();
  $("auth-msg").textContent = "Signing in…";
  const { data, error } = await sb.auth.signInWithPassword({ email: $("auth-email").value, password: $("auth-pass").value });
  if (error) return ($("auth-msg").textContent = error.message);
  enter(data.user);
};

$("signup-btn").onclick = async () => {
  const name = $("auth-name").value.trim() || "Reader";
  const { data, error } = await sb.auth.signUp({ email: $("auth-email").value, password: $("auth-pass").value, options: { data: { display_name: name } } });
  if (error) return ($("auth-msg").textContent = error.message);
  if (!data.session) return ($("auth-msg").textContent = "Check your email to confirm, then sign in.");
  enter(data.user);
};

$("signout-btn").onclick = async () => { await sb.auth.signOut(); location.reload(); };

async function enter(user) {
  me = user;
  const name = user.user_metadata?.display_name || $("auth-name").value.trim() || user.email.split("@")[0];
  await sb.from("profiles").upsert({ id: user.id, display_name: name }, { onConflict: "id", ignoreDuplicates: true });
  const { data } = await sb.from("profiles").select("*");
  profiles = Object.fromEntries((data || []).map((p) => [p.id, p.display_name]));
  show("library");
  loadLibrary();
}

// ---------- Library ----------
async function loadLibrary() {
  $("lib-msg").textContent = "Loading…";
  const [{ data: books, error }, { data: prog }] = await Promise.all([
    sb.from("books").select("*").order("created_at", { ascending: false }),
    sb.from("progress").select("*"),
  ]);
  if (error) return ($("lib-msg").textContent = error.message);
  const mine = {}, others = {};
  for (const p of prog || []) {
    if (p.user_id === me.id) mine[p.book_id] = p;
    else (others[p.book_id] ||= []).push(p);
  }

  const list = (books || []).filter((b) => shelfFilter === "all" || (mine[b.id]?.shelf || "want") === shelfFilter);
  $("lib-msg").textContent = books?.length ? (list.length ? "" : "Nothing on this shelf yet.") : "Your library is empty. Tap “＋ Free books” to add a classic, or upload an EPUB.";
  $("grid").innerHTML = list.map((b) => {
    const m = mine[b.id];
    const partner = (others[b.id] || []).map((p) => `
      <div class="bar partner"><span style="width:${Math.round(p.percent * 100)}%"></span></div>
      <div class="who">${esc(profiles[p.user_id] || "Partner")} · ${Math.round(p.percent * 100)}%</div>`).join("");
    return `
    <div class="book" data-id="${b.id}">
      <div class="cover">${b.cover_url ? `<img src="${esc(b.cover_url)}" alt="" loading="lazy">` : esc(b.title)}</div>
      <div class="meta">
        <div class="t">${esc(b.title)}</div>
        <div class="muted">${esc(b.author || "")}</div>
        <div class="bar"><span style="width:${Math.round((m?.percent || 0) * 100)}%"></span></div>
        <div class="who">You · ${Math.round((m?.percent || 0) * 100)}%</div>
        ${partner}
        <select class="shelf-sel" data-id="${b.id}">
          ${["want", "reading", "finished"].map((s) => `<option value="${s}" ${(m?.shelf || "want") === s ? "selected" : ""}>${{ want: "Want to read", reading: "Reading", finished: "Finished" }[s]}</option>`).join("")}
        </select>
      </div>
    </div>`;
  }).join("");
  window._books = Object.fromEntries((books || []).map((b) => [b.id, b]));
  window._mine = mine; window._others = others;
}

$("grid").onclick = (e) => {
  if (e.target.closest(".shelf-sel")) return;
  const card = e.target.closest(".book");
  if (card) openBook(window._books[card.dataset.id]);
};
$("grid").onchange = async (e) => {
  const sel = e.target.closest(".shelf-sel");
  if (!sel) return;
  await sb.from("progress").upsert({ user_id: me.id, book_id: sel.dataset.id, shelf: sel.value, updated_at: new Date().toISOString() });
  loadLibrary();
};
$("shelf-tabs").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return;
  shelfFilter = b.dataset.shelf;
  for (const x of $("shelf-tabs").children) x.classList.toggle("active", x === b);
  loadLibrary();
};

// Upload your own DRM-free EPUB
$("upload").onchange = async (e) => {
  const file = e.target.files[0]; if (!file) return;
  $("lib-msg").textContent = "Uploading…";
  try {
    const buf = await file.arrayBuffer();
    const tmp = ePub(buf);
    const meta = await tmp.loaded.metadata;
    let cover_url = null;
    const path = `uploads/${crypto.randomUUID()}.epub`;
    const up = await sb.storage.from("books").upload(path, file, { contentType: "application/epub+zip" });
    if (up.error) throw up.error;
    try {
      const coverHref = await tmp.coverUrl();
      if (coverHref) {
        const blob = await (await fetch(coverHref)).blob();
        const cpath = path.replace(".epub", ".jpg");
        if (!(await sb.storage.from("books").upload(cpath, blob, { contentType: blob.type })).error) {
          const { data } = await sb.storage.from("books").createSignedUrl(cpath, 60 * 60 * 24 * 365 * 10);
          cover_url = data?.signedUrl || null;
        }
      }
    } catch {}
    const { error } = await sb.from("books").insert({ title: meta.title || file.name.replace(/\.epub$/i, ""), author: meta.creator || "", cover_url, file_path: path, source: "upload" });
    if (error) throw error;
    loadLibrary();
  } catch (err) {
    $("lib-msg").textContent = "Upload failed: " + (err.message || err);
  }
  e.target.value = "";
};

// ---------- Free books (Project Gutenberg via Gutendex) ----------
$("discover-btn").onclick = () => { $("discover").showModal(); if (!$("results").children.length) search("popular"); };
$("search-form").onsubmit = (e) => { e.preventDefault(); search($("search-q").value.trim()); };

async function search(q) {
  $("search-msg").textContent = "Searching…";
  $("results").innerHTML = "";
  try {
    const url = q === "popular" || !q ? "https://gutendex.com/books/?languages=en" : `https://gutendex.com/books/?languages=en&search=${encodeURIComponent(q)}`;
    const data = await (await fetch(url)).json();
    const have = new Set(Object.values(window._books || {}).map((b) => b.gutenberg_id));
    $("search-msg").textContent = q === "popular" || !q ? "Most downloaded classics:" : `${data.count} results`;
    $("results").innerHTML = data.results.filter((b) => b.formats["application/epub+zip"]).map((b) => `
      <div class="result">
        <img src="${esc(b.formats["image/jpeg"] || "")}" alt="" loading="lazy">
        <div class="info"><strong>${esc(b.title)}</strong><br><span class="muted">${esc(b.authors.map((a) => a.name.split(", ").reverse().join(" ")).join(", "))}</span></div>
        <button data-gid="${b.id}" ${have.has(b.id) ? "disabled" : ""}>${have.has(b.id) ? "In library" : "Add"}</button>
      </div>`).join("");
  } catch (err) {
    $("search-msg").textContent = "Search failed. Check your connection.";
  }
}

$("results").onclick = async (e) => {
  const btn = e.target.closest("button[data-gid]"); if (!btn) return;
  btn.disabled = true; btn.textContent = "Adding…";
  const { data, error } = await sb.functions.invoke("import-gutenberg", { body: { id: Number(btn.dataset.gid) } });
  if (error || data?.error) { btn.disabled = false; btn.textContent = "Retry"; return alert("Couldn't add: " + (data?.error || error.message)); }
  btn.textContent = "In library";
  loadLibrary();
};

// ---------- Reader ----------
const THEMES = {
  light: { body: { background: "#fffdf8", color: "#222" } },
  sepia: { body: { background: "#f4ecd8", color: "#3b2f20" } },
  dark: { body: { background: "#1b1a18", color: "#ddd" }, a: { color: "#9cc" } },
};

async function openBook(b) {
  current = b;
  show("reader");
  $("reader-title").textContent = b.title;
  $("viewer").innerHTML = "";
  $("pct").textContent = "Opening…";
  const { data, error } = await sb.storage.from("books").download(b.file_path);
  if (error) { $("pct").textContent = "Couldn't open: " + error.message; return; }
  book = ePub(await data.arrayBuffer());
  rendition = book.renderTo("viewer", { width: "100%", height: "100%", flow: "paginated", spread: "auto" });
  for (const [k, v] of Object.entries(THEMES)) rendition.themes.register(k, v);
  applyPrefs();

  const saved = window._mine?.[b.id];
  await rendition.display(saved?.cfi || undefined);
  book.ready.then(() => book.locations.generate(1200)).then(() => updatePct());

  const partner = (window._others?.[b.id] || [])[0];
  $("partner-pct").textContent = partner ? `${profiles[partner.user_id] || "Partner"} is at ${Math.round(partner.percent * 100)}%` : "";

  // Draw existing highlights (yours in amber, partner's in green)
  const { data: hls } = await sb.from("highlights").select("*").eq("book_id", b.id);
  for (const h of hls || []) addMark(h);

  rendition.on("relocated", () => { updatePct(); clearTimeout(saveTimer); saveTimer = setTimeout(saveProgress, 1500); });
  rendition.on("selected", (cfiRange, contents) => {
    pendingSel = { cfiRange, text: contents.window.getSelection().toString() };
    $("sel-pop").classList.remove("hidden");
  });
  rendition.on("keyup", keyNav);
  const toc = await book.loaded.navigation;
  $("toc-list").innerHTML = toc.toc.map((t) => `<li data-href="${esc(t.href)}">${esc(t.label.trim())}</li>`).join("");
}

function addMark(h) {
  const yours = h.user_id === me.id;
  rendition.annotations.highlight(h.cfi_range, {}, () => {
    alert(`${yours ? "You" : profiles[h.user_id] || "Partner"}: “${h.text}”${h.note ? "\n\nNote: " + h.note : ""}`);
  }, "hl", { fill: yours ? "#f5c26b" : "#7fc29b", "fill-opacity": "0.4" });
}

function updatePct() {
  const loc = rendition?.currentLocation();
  if (!loc?.start || !book.locations.length()) return;
  const p = book.locations.percentageFromCfi(loc.start.cfi);
  $("pct").textContent = `${Math.round(p * 100)}%`;
}

async function saveProgress() {
  const loc = rendition?.currentLocation(); if (!loc?.start || !current) return;
  const percent = book.locations.length() ? book.locations.percentageFromCfi(loc.start.cfi) : (window._mine?.[current.id]?.percent || 0);
  const prev = window._mine?.[current.id]?.shelf;
  const shelf = percent > 0.98 ? "finished" : prev === "finished" ? "finished" : "reading";
  const row = { user_id: me.id, book_id: current.id, cfi: loc.start.cfi, percent, shelf, updated_at: new Date().toISOString() };
  (window._mine ||= {})[current.id] = row;
  await sb.from("progress").upsert(row);
}

function applyPrefs() {
  rendition.themes.select(prefs.theme);
  rendition.themes.fontSize(prefs.font + "%");
  $("reader").className = "screen " + prefs.theme;
  $("theme-sel").value = prefs.theme;
  localStorage.setItem("margins-prefs", JSON.stringify(prefs));
}

function keyNav(e) { if (e.key === "ArrowLeft") rendition.prev(); if (e.key === "ArrowRight") rendition.next(); }
document.addEventListener("keyup", (e) => rendition && !$("reader").classList.contains("hidden") && keyNav(e));

$("prev").onclick = () => rendition?.prev();
$("next").onclick = () => rendition?.next();
$("font-up").onclick = () => { prefs.font = Math.min(200, prefs.font + 10); applyPrefs(); };
$("font-down").onclick = () => { prefs.font = Math.max(60, prefs.font - 10); applyPrefs(); };
$("theme-sel").onchange = (e) => { prefs.theme = e.target.value; applyPrefs(); };
$("toc-btn").onclick = () => $("toc").showModal();
$("toc-list").onclick = (e) => { const li = e.target.closest("li"); if (li) { rendition.display(li.dataset.href); $("toc").close(); } };

$("back-btn").onclick = async () => {
  await saveProgress();
  book?.destroy(); rendition = null; book = null; current = null;
  $("sel-pop").classList.add("hidden");
  show("library"); loadLibrary();
};

async function saveHighlight(withNote) {
  if (!pendingSel) return;
  const note = withNote ? prompt("Your note:") : null;
  if (withNote && note === null) return;
  const row = { book_id: current.id, user_id: me.id, cfi_range: pendingSel.cfiRange, text: pendingSel.text, note };
  const { error } = await sb.from("highlights").insert(row);
  if (error) return alert(error.message);
  addMark(row);
  pendingSel = null;
  $("sel-pop").classList.add("hidden");
  rendition.getContents().forEach((c) => c.window.getSelection().removeAllRanges());
}
$("hl-btn").onclick = () => saveHighlight(false);
$("hl-note-btn").onclick = () => saveHighlight(true);

$("notes-btn").onclick = async () => {
  const { data } = await sb.from("highlights").select("*").eq("book_id", current.id).order("created_at");
  $("notes-list").innerHTML = (data || []).length ? data.map((h) => `
    <li data-cfi="${esc(h.cfi_range)}"><strong>${esc(h.user_id === me.id ? "You" : profiles[h.user_id] || "Partner")}:</strong> “${esc(h.text)}”
    ${h.note ? `<div class="note">✎ ${esc(h.note)}</div>` : ""}</li>`).join("") : "<li class='muted'>No highlights yet. Select some text to add one.</li>";
  $("notes").showModal();
};
$("notes-list").onclick = (e) => { const li = e.target.closest("li[data-cfi]"); if (li) { rendition.display(li.dataset.cfi); $("notes").close(); } };

boot();
