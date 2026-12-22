// ================= Light / dark mode =================
// Dark is the default. The choice is remembered in this browser only.
// Drawn icons (SVG), so they look the same on every phone and computer.
const SUN_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
  <circle cx="12" cy="12" r="4.2"/>
  <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>
</svg>`;
const MOON_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>
</svg>`;
function savedTheme() {
  try { return localStorage.getItem("theme") || "dark"; } catch { return "dark"; }
}

function applyTheme(theme) {
  if (theme === "light") document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  try { localStorage.setItem("theme", theme); } catch {}

  const button = document.querySelector(".theme-toggle");
  if (button) {
    button.innerHTML = theme === "light" ? MOON_ICON : SUN_ICON;
    button.title = theme === "light" ? "Switch to dark mode" : "Switch to light mode";
    button.setAttribute("aria-label", button.title);
  }
}

function makeThemeToggle() {
  const nav = document.querySelector(".nav-links");
  if (!nav) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "theme-toggle";
  button.addEventListener("click", () => {
    applyTheme(savedTheme() === "light" ? "dark" : "light");
  });
  nav.appendChild(button);
}

makeThemeToggle();
applyTheme(savedTheme());

// ================= Accounts (Supabase) =================
// The browser talks to Supabase only for signing in. Everything else goes through our server.
let supabasePromise;

function getSupabase() {
  if (!supabasePromise) {
    supabasePromise = (async () => {
      try {
        const config = await (await fetch("/api/config")).json();
        if (!config.configured || !window.supabase) return null;
        return window.supabase.createClient(config.url, config.key);
      } catch {
        return null;
      }
    })();
  }
  return supabasePromise;
}

// Call our server as the signed-in person. Throws an Error with the server's message.
async function authFetch(url, options = {}) {
  const sb = await getSupabase();
  const session = sb ? (await sb.auth.getSession()).data.session : null;
  const headers = { "content-type": "application/json", ...(options.headers || {}) };
  if (session) headers.authorization = "Bearer " + session.access_token;

  const response = await fetch(url, { ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || "Server said " + response.status);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

const USER_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
  <circle cx="12" cy="8.5" r="3.8"/>
  <path d="M4.5 20c1.3-3.6 4.2-5.5 7.5-5.5s6.2 1.9 7.5 5.5"/>
</svg>`;

// A small person icon in the top bar: "Sign in", or your account once signed in.
async function makeAccountLink() {
  const nav = document.querySelector(".nav-links");
  if (!nav) return;
  const sb = await getSupabase();
  if (!sb) return; // accounts not set up yet

  const link = document.createElement("a");
  link.className = "icon-button";
  link.href = "account.html";
  link.innerHTML = USER_ICON;
  nav.insertBefore(link, nav.querySelector(".theme-toggle"));

  const update = session => {
    link.title = session ? "Your account" : "Sign in";
    link.setAttribute("aria-label", link.title);
    link.classList.toggle("signed-in", Boolean(session));
  };
  update((await sb.auth.getSession()).data.session);
  sb.auth.onAuthStateChange((event, session) => update(session));
}

makeAccountLink();

// Code shared by every page: book cards, chips and helpers.

const TROPES = [
  "found family", "enemies to lovers", "friends to lovers", "slow burn",
  "forced proximity", "fake dating", "second chance", "chosen one",
  "morally grey", "dark academia", "magic school", "heist",
  "unreliable narrator", "time travel", "dragons"
];

async function getJSON(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Server said " + response.status);
  return response.json();
}

function metaLine(book) {
  if (book.comingSoon && book.releaseDate) {
    const date = new Date(book.releaseDate + "T12:00:00");
    return "Out " + date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  const parts = [];
  if (book.rating) parts.push("★ " + book.rating.toFixed(1));
  if (book.readers) parts.push(book.readers.toLocaleString() + " readers");
  return parts.join(" · ");
}

// Make text safe to put inside HTML, so a title like "<b>" shows as text.
function escapeHTML(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

// Each book opens Tropebound's own page, e.g. book.html?slug=fourth-wing
function bookPageUrl(book) {
  return book.slug ? "book.html?slug=" + encodeURIComponent(book.slug) : book.link;
}

function coverHTML(book) {
  return book.cover
    ? `<img class="cover" src="${escapeHTML(book.cover)}" alt="Cover of ${escapeHTML(book.title)}" loading="lazy">`
    : `<div class="cover no-cover">${escapeHTML(book.title)}</div>`;
}

function makeCard(book) {
  const card = document.createElement("a");
  card.className = "book";
  card.href = bookPageUrl(book);
  card.innerHTML = `
    ${coverHTML(book)}
    <div class="book-info">
      <h3>${escapeHTML(book.title)}</h3>
      <p>${escapeHTML(book.author)}</p>
      <p class="meta">${escapeHTML(metaLine(book))}</p>
    </div>
  `;
  return card;
}

function showGrid(container, books) {
  container.innerHTML = "";
  for (const book of books) container.appendChild(makeCard(book));
}

// Build the trope chips. onPick runs when one is clicked.
function makeChips(container, onPick) {
  for (const trope of TROPES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = trope;
    chip.dataset.trope = trope;
    chip.addEventListener("click", () => onPick(trope));
    container.appendChild(chip);
  }

  const surprise = document.createElement("button");
  surprise.type = "button";
  surprise.className = "chip surprise";
  surprise.textContent = "✦ Surprise me";
  surprise.addEventListener("click", () => {
    onPick(TROPES[Math.floor(Math.random() * TROPES.length)]);
  });
  container.appendChild(surprise);
}

function highlightChip(container, trope) {
  for (const chip of container.querySelectorAll(".chip")) {
    chip.classList.toggle("active", chip.dataset.trope === trope);
  }
}
