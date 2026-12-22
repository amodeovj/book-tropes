// ================= The admin panel =================
const $ = id => document.getElementById(id);
let sb;

function say(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle("error", isError);
}

function showOnly(id) {
  for (const name of ["enroll", "challenge", "panel"]) $(name).hidden = name !== id;
  $("status").hidden = Boolean(id);
}

function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// ================= Who are you? =================
async function start() {
  sb = await getSupabase();
  if (!sb) return say("status", "Accounts aren't set up yet. Add the Supabase keys to .env and restart the server.");

  const { data } = await sb.auth.getSession();
  if (!data.session) {
    location.replace("account.html?next=admin.html");
    return;
  }

  let me;
  try {
    me = await authFetch("/api/me");
  } catch (error) {
    return say("status", error.message, true);
  }
  if (!me.isAdmin) {
    return say("status", "This page is for the site's admin only. Make sure ADMIN_EMAIL in .env is your email, and that you've confirmed it.", true);
  }

  await checkTwoStep();
}

// ================= Two-step verification =================
async function checkTwoStep() {
  const { data: level } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (level?.currentLevel === "aal2") return openPanel();

  const { data: factors, error } = await sb.auth.mfa.listFactors();
  if (error) return say("status", error.message, true);

  const verified = factors.totp[0];
  if (verified) {
    showOnly("challenge");
    $("challenge-form").code.focus();
    $("challenge-form").onsubmit = event => {
      event.preventDefault();
      confirmCode(verified.id, event.target, "challenge-message");
    };
  } else {
    await startEnroll(factors.all);
  }
}

async function startEnroll(allFactors) {
  // Clear away any half-finished setup from before.
  for (const factor of allFactors.filter(f => f.status !== "verified")) {
    await sb.auth.mfa.unenroll({ factorId: factor.id });
  }

  const { data, error } = await sb.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "Tropebound admin " + new Date().toISOString().slice(0, 10),
    issuer: "Tropebound"
  });
  if (error) {
    return say("status", "Couldn't start two-step setup: " + error.message +
      ". In Supabase, check that TOTP is turned on under Authentication → Multi-Factor.", true);
  }

  $("qr").src = data.totp.qr_code;
  $("secret").textContent = data.totp.secret;
  showOnly("enroll");
  $("enroll-form").onsubmit = event => {
    event.preventDefault();
    confirmCode(data.id, event.target, "enroll-message");
  };
}

async function confirmCode(factorId, form, messageId) {
  const button = form.querySelector("button");
  button.disabled = true;
  say(messageId, "Checking…");
  try {
    const { data: challenge, error: challengeError } = await sb.auth.mfa.challenge({ factorId });
    if (challengeError) throw challengeError;
    const { error } = await sb.auth.mfa.verify({
      factorId,
      challengeId: challenge.id,
      code: form.code.value.trim()
    });
    if (error) throw error;
    say(messageId, "");
    openPanel();
  } catch (error) {
    say(messageId, /invalid/i.test(error.message)
      ? "That code didn't work. Codes change every 30 seconds, so try the newest one."
      : error.message, true);
    form.code.select();
  } finally {
    button.disabled = false;
  }
}

// ================= The panel =================
function openPanel() {
  showOnly("panel");
  loadList();
}

function showTab(name) {
  for (const tab of document.querySelectorAll(".admin-tab")) {
    tab.classList.toggle("active", tab.dataset.tab === name);
  }
  for (const body of ["list", "edit", "import"]) $("tab-" + body).hidden = body !== name;
}

for (const tab of document.querySelectorAll(".admin-tab")) {
  tab.addEventListener("click", () => {
    if (tab.dataset.tab === "edit" && !field("book_id").value) clearForm();
    showTab(tab.dataset.tab);
    if (tab.dataset.tab === "list") loadList();
  });
}

// Every server call goes through here, so an expired two-step session sends you back.
async function adminFetch(url, options) {
  try {
    return await authFetch(url, options);
  } catch (error) {
    if (error.body?.needsTwoStep) checkTwoStep();
    throw error;
  }
}

// ---------- Your books ----------
const listState = { q: "", page: 1 };
let listTimer;

$("list-search").addEventListener("input", event => {
  clearTimeout(listTimer);
  listTimer = setTimeout(() => {
    listState.q = event.target.value.trim();
    listState.page = 1;
    loadList();
  }, 400);
});

async function loadList() {
  say("list-note", "Loading your books…");
  $("book-list").innerHTML = "";
  $("list-pages").innerHTML = "";
  try {
    const data = await adminFetch("/api/admin/books?" + new URLSearchParams(listState));
    if (data.total === 0) {
      say("list-note", listState.q
        ? "No books match that title."
        : "No books yet. Add one by hand, or import a CSV file.");
      return;
    }
    say("list-note", `${data.total.toLocaleString()} book${data.total === 1 ? "" : "s"} in your library`);
    for (const book of data.books) $("book-list").appendChild(bookRow(book));

    const pages = Math.ceil(data.total / data.perPage);
    if (pages > 1) {
      const prev = make("button", "", "← Previous");
      prev.disabled = data.page === 1;
      prev.onclick = () => { listState.page--; loadList(); };
      const label = make("span", "", `Page ${data.page} of ${pages}`);
      const next = make("button", "", "Next →");
      next.disabled = data.page >= pages;
      next.onclick = () => { listState.page++; loadList(); };
      $("list-pages").append(prev, label, next);
    }
  } catch (error) {
    say("list-note", error.message, true);
  }
}

function bookRow(book) {
  const row = make("div", "admin-row");

  const cover = book.cover_url ? make("img", "admin-thumb") : make("div", "admin-thumb no-cover", "");
  if (book.cover_url) {
    cover.src = book.cover_url;
    cover.alt = "";
  }

  const info = make("div", "admin-row-info");
  info.append(
    make("strong", "", book.title),
    make("span", "", (book.authors || []).join(", ") || "Unknown author"),
    make("span", "meta", (book.tropes || []).slice(0, 4).join(" · "))
  );

  const actions = make("div", "admin-row-actions");
  const view = make("a", "small-button", "View");
  view.href = "book.html?slug=" + encodeURIComponent(book.slug);
  view.target = "_blank";
  const edit = make("button", "small-button", "Edit");
  edit.onclick = () => editBook(book);
  const remove = make("button", "small-button danger", "Delete");
  remove.onclick = async () => {
    if (!confirm(`Delete "${book.title}"? This can't be undone.`)) return;
    try {
      await adminFetch("/api/admin/books/" + book.id, { method: "DELETE" });
      row.remove();
      loadList();
    } catch (error) {
      alert(error.message);
    }
  };
  actions.append(view, edit, remove);

  row.append(cover, info, actions);
  return row;
}

// ---------- Add or edit a book ----------
const form = $("book-form");
const field = name => form.elements[name];
const LIST_FIELDS = ["authors", "tropes", "genres", "moods"];

function fillForm(book) {
  for (const element of form.elements) {
    if (!element.name) continue;
    const value = book[element.name];
    element.value = Array.isArray(value) ? value.join(", ") : (value ?? "");
  }
  updatePreview();
}

function clearForm() {
  form.reset();
  field("book_id").value = "";
  field("hardcover_slug").value = "";
  $("form-title").textContent = "New book";
  $("lookup-results").innerHTML = "";
  say("form-message", "");
  updatePreview();
}

function editBook(book) {
  clearForm();
  fillForm(book);
  field("book_id").value = book.id;
  $("form-title").textContent = "Editing: " + book.title;
  showTab("edit");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function updatePreview() {
  const url = field("cover_url").value.trim();
  $("cover-preview").hidden = !/^https?:\/\//.test(url);
  if (!$("cover-preview").hidden) $("cover-preview").src = url;
}

field("cover_url").addEventListener("input", updatePreview);
$("clear-form").addEventListener("click", clearForm);

form.addEventListener("submit", async event => {
  event.preventDefault();
  const book = {};
  for (const element of form.elements) {
    if (element.name && element.name !== "book_id") book[element.name] = element.value;
  }
  for (const key of LIST_FIELDS) book[key] = book[key].split(",").map(s => s.trim()).filter(Boolean);

  const id = field("book_id").value;
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  say("form-message", "Saving…");
  try {
    const result = await adminFetch(id ? "/api/admin/books/" + id : "/api/admin/books", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(book)
    });
    field("book_id").value = result.book.id;
    $("form-title").textContent = "Editing: " + result.book.title;
    $("form-message").classList.remove("error");
    $("form-message").innerHTML = "";
    $("form-message").append("Saved! ");
    const link = make("a", "", "See its page →");
    link.href = "book.html?slug=" + encodeURIComponent(result.book.slug);
    link.target = "_blank";
    $("form-message").append(link);
  } catch (error) {
    say("form-message", error.message, true);
  } finally {
    button.disabled = false;
  }
});

// ---------- Fill in from Hardcover ----------
$("lookup-form").addEventListener("submit", async event => {
  event.preventDefault();
  const q = event.target.q.value.trim();
  const box = $("lookup-results");
  box.innerHTML = "";
  if (!q) return;
  box.append(make("p", "section-note", "Searching Hardcover…"));
  try {
    const { results } = await adminFetch("/api/admin/lookup?q=" + encodeURIComponent(q));
    box.innerHTML = "";
    if (!results.length) return box.append(make("p", "section-note", "Nothing found. Try other words."));
    for (const result of results) {
      const button = make("button", "lookup-result");
      button.type = "button";
      if (result.cover) {
        const img = make("img");
        img.src = result.cover;
        img.alt = "";
        button.append(img);
      }
      const text = make("span");
      text.append(make("strong", "", result.title), make("span", "", [result.author, result.year].filter(Boolean).join(" · ")));
      button.append(text);
      button.onclick = () => pickFromHardcover(result.slug);
      box.append(button);
    }
  } catch (error) {
    box.innerHTML = "";
    box.append(make("p", "form-message error", error.message));
  }
});

async function pickFromHardcover(slug) {
  say("form-message", "Getting the details…");
  try {
    const { book } = await adminFetch("/api/admin/hardcover/" + encodeURIComponent(slug));
    const id = field("book_id").value; // keep editing the same book if we were editing one
    fillForm(book);
    field("book_id").value = id;
    $("lookup-results").innerHTML = "";
    say("form-message", "Filled in from Hardcover. Check everything, then press Save book.");
  } catch (error) {
    say("form-message", error.message, true);
  }
}

// ================= CSV import =================
// Read CSV text into rows of cells. Handles quotes, commas and line breaks inside quotes.
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  text = text.replace(/^\uFEFF/, ""); // Excel sometimes adds an invisible mark at the start

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell); cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

// Accept a few different spellings of each column name.
const COLUMN_NAMES = {
  title: "title", book: "title", book_title: "title",
  author: "authors", authors: "authors", writer: "authors",
  isbn: "isbn", isbn13: "isbn", isbn_13: "isbn", isbn10: "isbn",
  tropes: "tropes", trope: "tropes", tags: "tropes",
  genres: "genres", genre: "genres",
  moods: "moods", mood: "moods",
  description: "description", summary: "description", blurb: "description",
  cover_url: "cover_url", cover: "cover_url", image: "cover_url",
  pages: "pages", page_count: "pages",
  release_date: "release_date", published: "release_date", year: "release_date", publication_date: "release_date",
  series: "series_name", series_name: "series_name",
  series_position: "series_position", series_number: "series_position", number_in_series: "series_position",
  subtitle: "subtitle"
};

let importRows = [];

$("csv-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  const rows = parseCSV(await file.text());
  if (rows.length < 2) {
    $("import-preview").hidden = false;
    $("import-summary").textContent = "That file looks empty. It needs a header row and at least one book.";
    $("start-import").hidden = true;
    return;
  }

  const headers = rows[0].map(h => COLUMN_NAMES[h.trim().toLowerCase().replace(/[\s-]+/g, "_")] || null);
  if (!headers.includes("title")) {
    $("import-preview").hidden = false;
    $("import-summary").textContent = "I couldn't find a \"title\" column. Check the first row of the file.";
    $("start-import").hidden = true;
    return;
  }

  importRows = rows.slice(1).map(cells => {
    const book = {};
    headers.forEach((key, i) => { if (key && cells[i]?.trim()) book[key] = cells[i].trim(); });
    return book;
  }).filter(book => book.title);

  const unknown = rows[0].filter((h, i) => !headers[i] && h.trim());
  $("import-summary").textContent = `${importRows.length} book${importRows.length === 1 ? "" : "s"} ready to import.` +
    (unknown.length ? ` Ignoring these columns: ${unknown.join(", ")}.` : "");

  // Show the first few rows so you can check them.
  const table = $("preview-table");
  table.innerHTML = "";
  const used = [...new Set(headers.filter(Boolean))];
  const head = table.createTHead().insertRow();
  for (const key of used) head.append(make("th", "", key));
  const body = table.createTBody();
  for (const book of importRows.slice(0, 5)) {
    const tr = body.insertRow();
    for (const key of used) tr.insertCell().textContent = (book[key] || "").slice(0, 60);
  }

  $("start-import").hidden = false;
  $("import-preview").hidden = false;
  $("import-progress").hidden = true;
});

$("start-import").addEventListener("click", async () => {
  if (!importRows.length) return;
  const button = $("start-import");
  button.disabled = true;
  $("import-progress").hidden = false;
  $("import-log").innerHTML = "";

  const fill = $("fill-missing").checked;
  const counts = { added: 0, updated: 0, skipped: 0, error: 0 };
  const chunkSize = 5;

  for (let i = 0; i < importRows.length; i += chunkSize) {
    const chunk = importRows.slice(i, i + chunkSize);
    $("progress-text").textContent = `Importing ${Math.min(i + chunkSize, importRows.length)} of ${importRows.length}…`;
    try {
      const { results } = await adminFetch("/api/admin/import", {
        method: "POST",
        body: JSON.stringify({ rows: chunk, fill })
      });
      for (const result of results) {
        counts[result.status] = (counts[result.status] || 0) + 1;
        const line = make("li", result.status, `${result.status}: ${result.title}` + (result.message ? ` (${result.message})` : ""));
        $("import-log").prepend(line);
      }
    } catch (error) {
      counts.error += chunk.length;
      $("import-log").prepend(make("li", "error", `Rows ${i + 1}–${i + chunk.length} failed: ${error.message}`));
    }
    $("progress-bar").style.width = Math.round(Math.min(i + chunkSize, importRows.length) / importRows.length * 100) + "%";
  }

  $("progress-text").textContent =
    `Done! ${counts.added} added, ${counts.updated} updated` +
    (counts.skipped ? `, ${counts.skipped} skipped` : "") +
    (counts.error ? `, ${counts.error} with errors` : "") + ".";
  button.disabled = false;
});

// A ready-made CSV to fill in.
$("template-link").addEventListener("click", event => {
  event.preventDefault();
  const csv = [
    "title,author,isbn,tropes,genres,series,series_position,release_date,pages,cover_url,description",
    '"Fourth Wing","Rebecca Yarros",9781649374042,"enemies to lovers; dragons; magic school","Fantasy; Romance","The Empyrean",1,2023-05-02,,,',
    '"The House in the Cerulean Sea","TJ Klune",,"found family","Fantasy",,,,,,'
  ].join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  link.download = "tropebound-template.csv";
  link.click();
  URL.revokeObjectURL(link.href);
});

start();
