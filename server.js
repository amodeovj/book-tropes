// Tropebound's server: it keeps the secret keys safe, asks Hardcover for books,
// keeps Tropebound's own books and accounts in Supabase, and serves the web pages.
require("dotenv").config();
const express = require("express");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const PORT = 3000;
const HARDCOVER_URL = "https://api.hardcover.app/v1/graphql";
const BOOKS_PER_PAGE = 24;

let token = (process.env.HARDCOVER_TOKEN || "").trim();
if (token && !token.startsWith("Bearer ")) token = "Bearer " + token;

// ---------- Supabase: accounts and Tropebound's own books ----------
const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim();
const SUPABASE_PUBLISHABLE_KEY = (process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
const SUPABASE_SECRET_KEY = (process.env.SUPABASE_SECRET_KEY || "").trim();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const supabaseReady = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && SUPABASE_SECRET_KEY);

// The secret key lets the server do anything, so it never leaves this file's computer.
const db = supabaseReady
  ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null;

app.use(express.json({ limit: "2mb" }));
app.use(express.static("public"));

// ---------- Talking to Hardcover ----------
// Hardcover allows bursts of about 10 requests, then roughly one a second.
// This "token bucket" waits a moment when we're going too fast (e.g. big CSV imports).
let hardcoverTokens = 8;
let lastRefill = Date.now();

async function waitForTurn() {
  for (;;) {
    const now = Date.now();
    hardcoverTokens = Math.min(8, hardcoverTokens + (now - lastRefill) / 1000);
    lastRefill = now;
    if (hardcoverTokens >= 1) {
      hardcoverTokens -= 1;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

async function askHardcover(query, variables = {}) {
  await waitForTurn();
  const response = await fetch(HARDCOVER_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: token,
      "user-agent": "Tropebound (personal project)"
    },
    body: JSON.stringify({ query, variables })
  });
  const result = await response.json();
  if (!response.ok || result.errors || result.error) {
    throw new Error(JSON.stringify(result.errors || result.error || response.status));
  }
  return result.data;
}

// ---------- Remembering answers for a while ----------
const cache = new Map();

async function remember(key, minutes, work) {
  const saved = cache.get(key);
  if (saved && saved.expires > Date.now()) return saved.value;
  const value = await work();
  cache.set(key, { value, expires: Date.now() + minutes * 60 * 1000 });
  return value;
}

// ---------- Book details we ask for ----------
const BOOK_FIELDS = `
  id
  title
  slug
  rating
  users_count
  release_date
  release_year
  image { url }
  contributions(limit: 1) { author { name } }
`;

const BOOKS_QUERY = `
  query ($where: books_bool_exp!, $orderBy: [books_order_by!], $limit: Int!, $offset: Int!) {
    books(where: $where, order_by: $orderBy, limit: $limit, offset: $offset) {
      ${BOOK_FIELDS}
    }
  }
`;

// Rules every book must pass: main version, has a cover, not non-fiction.
function baseFilters() {
  return {
    canonical_id: { _is_null: true },
    image_id: { _is_null: false },
    _or: [
      { literary_type_id: { _eq: 1 } },
      { literary_type_id: { _is_null: true } }
    ]
  };
}

function simplifyBook(book) {
  return {
    title: book.title,
    slug: book.slug,
    author: book.contributions?.[0]?.author?.name || "Unknown author",
    cover: book.image?.url || null,
    link: "https://hardcover.app/books/" + book.slug,
    rating: book.rating ? Number(book.rating) : null,
    readers: book.users_count,
    releaseDate: book.release_date,
    year: book.release_year
  };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// ---------- Trending ----------
async function trendingBooks(period) {
  const idData = await askHardcover(`{
    books_trending(duration: ${period}, limit: 60) { ids error }
  }`);
  const ids = idData.books_trending.ids || [];

  const data = await askHardcover(BOOKS_QUERY, {
    where: { ...baseFilters(), id: { _in: ids } },
    orderBy: [],
    limit: 100,
    offset: 0
  });

  // Put the books back in trending order.
  const byId = new Map(data.books.map(book => [book.id, book]));
  return ids.map(id => byId.get(id)).filter(Boolean).map(simplifyBook);
}

app.get("/api/trending", async (req, res) => {
  const period = req.query.period === "week" ? "week" : "month";
  try {
    const books = await remember("trending:" + period, 60, () => trendingBooks(period));
    res.json({ books });
  } catch (error) {
    console.error("Trending failed:", error.message);
    res.status(502).json({ error: "Couldn't get trending books" });
  }
});

// ---------- Coming soon ----------
app.get("/api/coming-soon", async (req, res) => {
  try {
    const books = await remember("coming-soon", 360, async () => {
      const later = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const data = await askHardcover(BOOKS_QUERY, {
        where: { ...baseFilters(), release_date: { _gt: today(), _lte: later } },
        orderBy: [{ users_count: "desc" }],
        limit: 12,
        offset: 0
      });
      return data.books.map(simplifyBook);
    });
    res.json({ books });
  } catch (error) {
    console.error("Coming soon failed:", error.message);
    res.status(502).json({ error: "Couldn't get upcoming books" });
  }
});

// ---------- Browsing the whole library ----------
const SORTS = {
  popular: { orderBy: [{ users_count: "desc" }], extra: {} },
  rating: { orderBy: [{ rating: "desc_nulls_last" }], extra: { ratings_count: { _gte: 100 } } },
  newest: { orderBy: [{ release_date: "desc_nulls_last" }], extra: { users_count: { _gte: 25 } } }
};
const SEARCH_TYPES = ["trope", "author", "title"];

// Which parts of a book the text search looks at, and how much each counts.
const TROPE_FIELDS = ["tags,genres,moods", "3,2,1"];
const TITLE_FIELDS = ["title,alternative_titles,series_names", "5,3,2"];
const AUTHOR_FIELDS = ["author_names", "1"];

// Add the sort's extra rules, e.g. "newest" skips books not out yet.
function withSort(where, sortName) {
  const full = { ...where, ...SORTS[sortName].extra };
  if (sortName === "newest") full.release_date = { _lte: today() };
  return full;
}

// Ask Hardcover for one page of books matching some rules.
async function queryBooks(where, sortName, page) {
  const data = await askHardcover(BOOKS_QUERY, {
    where: withSort(where, sortName),
    orderBy: SORTS[sortName].orderBy,
    limit: BOOKS_PER_PAGE,
    offset: (page - 1) * BOOKS_PER_PAGE
  });
  return data.books.map(simplifyBook);
}

// Count how many books match, so we know how many pages there are.
async function countBooks(where, sortName, key) {
  return remember(`count:${key}:${sortName}`, 360, async () => {
    try {
      const data = await askHardcover(`
        query ($where: books_bool_exp!) {
          books_aggregate(where: $where) { aggregate { count } }
        }
      `, { where: withSort(where, sortName) });
      return data.books_aggregate.aggregate.count;
    } catch (error) {
      console.error("Count failed:", error.message);
      return null;
    }
  });
}

// Hardcover's text search, used for titles and as a backup plan.
async function textSearch(q, page, fields, weights) {
  const data = await askHardcover(`
    query ($q: String!, $page: Int!) {
      search(
        query: $q
        query_type: "Book"
        per_page: ${BOOKS_PER_PAGE}
        page: $page
        fields: ${JSON.stringify(fields)}
        weights: ${JSON.stringify(weights)}
        typos: "2"
        sort: "_text_match:desc,users_count:desc"
      ) { results }
    }
  `, { q, page });

  const results = data.search.results;
  const books = (results.hits || []).map(hit => {
    const doc = hit.document;
    return {
      title: doc.title,
      slug: doc.slug,
      author: doc.author_names?.[0] || "Unknown author",
      cover: doc.image?.url || null,
      link: "https://hardcover.app/books/" + doc.slug,
      rating: doc.rating ? Number(doc.rating) : null,
      readers: doc.users_count,
      year: doc.release_year
    };
  });
  return { books, total: results.found || 0, usedTextSearch: true };
}

// Find Hardcover's tag for a trope, e.g. "found family" -> "found-family".
async function findTags(trope) {
  const slug = trope.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return remember("tag:" + slug, 24 * 60, async () => {
    const data = await askHardcover(`
      query ($slug: String!) {
        tags(where: { slug: { _eq: $slug } }) { id count }
      }
    `, { slug });
    return data.tags;
  });
}

// Find the best-matching author, e.g. "robert jordan".
async function findAuthor(name) {
  return remember("author:" + name, 24 * 60, async () => {
    const data = await askHardcover(`
      query ($q: String!) {
        search(query: $q, query_type: "Author", per_page: 1, page: 1) { ids results }
      }
    `, { q: name });
    const id = Number(data.search.ids?.[0]);
    const found = data.search.results?.hits?.[0]?.document;
    return id ? { id, name: found?.name || name } : null;
  });
}

async function browseBooks(by, q, sortName, page) {
  // Nothing typed: the whole library, no page limit.
  if (!q) {
    const books = await queryBooks(baseFilters(), sortName, page);
    const total = await countBooks(baseFilters(), sortName, "all");
    return { books, total };
  }

  if (by === "author") {
    try {
      const author = await findAuthor(q);
      if (author) {
        const where = { ...baseFilters(), contributions: { author_id: { _eq: author.id } } };
        const books = await queryBooks(where, sortName, page);
        if (books.length > 0 || page > 1) {
          const total = await countBooks(where, sortName, "author:" + author.id);
          return { books, total, label: author.name };
        }
      }
    } catch (error) {
      console.error("Author browse failed, using text search:", error.message);
    }
    return textSearch(q, page, ...AUTHOR_FIELDS);
  }

  if (by === "title") {
    return textSearch(q, page, ...TITLE_FIELDS);
  }

  // Trope: every book carrying that tag.
  try {
    const tags = await findTags(q);
    if (tags.length > 0) {
      const where = { ...baseFilters(), taggings: { tag_id: { _in: tags.map(tag => tag.id) } } };
      const books = await queryBooks(where, sortName, page);
      const counted = await countBooks(where, sortName, "tags:" + tags.map(tag => tag.id).join("-"));
      return { books, total: counted ?? Math.max(...tags.map(tag => tag.count)) };
    }
  } catch (error) {
    console.error("Tag browse failed, using text search:", error.message);
  }
  return textSearch(q, page, ...TROPE_FIELDS);
}

app.get("/api/books", async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase().slice(0, 60);
  const by = SEARCH_TYPES.includes(req.query.by) ? req.query.by : "trope";
  const sortName = SORTS[req.query.sort] ? req.query.sort : "popular";
  const page = Math.max(1, parseInt(req.query.page) || 1);

  try {
    const result = await remember(`books:${by}:${q}:${sortName}:${page}`, 60,
      () => browseBooks(by, q, sortName, page));
    // Tropebound's own books that match, shown above the library results on page 1.
    const shelf = page === 1 ? await ownShelf(by, q) : [];
    res.json({
      ...result,
      shelf,
      page,
      perPage: BOOKS_PER_PAGE,
      hasMore: result.books.length === BOOKS_PER_PAGE
    });
  } catch (error) {
    console.error("Browse failed:", error.message);
    res.status(502).json({ error: "Couldn't load books right now" });
  }
});

// ---------- One book's own page ----------
// Hardcover groups a book's tags by kind: "Genre", "Mood", "Tag", "Content Warning".
function tagList(cachedTags, kind) {
  const list = cachedTags && Array.isArray(cachedTags[kind]) ? cachedTags[kind] : [];
  return list
    .map(item => (typeof item === "string" ? item : item?.tag))
    .filter(Boolean)
    .slice(0, 15);
}

// Hardcover keeps a list of similar books for each book. Fetch the first dozen.
async function similarBooks(ids) {
  const wanted = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean).slice(0, 24);
  if (wanted.length === 0) return [];
  const data = await askHardcover(BOOKS_QUERY, {
    where: { ...baseFilters(), id: { _in: wanted } },
    orderBy: [],
    limit: 24,
    offset: 0
  });
  const byId = new Map(data.books.map(book => [book.id, book]));
  return wanted.map(id => byId.get(id)).filter(Boolean).slice(0, 12).map(simplifyBook);
}

async function bookDetails(slug) {
  const data = await askHardcover(`
    query ($slug: String!) {
      books(where: { slug: { _eq: $slug } }, limit: 1) {
        id
        title
        subtitle
        slug
        description
        pages
        release_date
        release_year
        rating
        ratings_count
        users_count
        users_read_count
        image { url }
        cached_tags
        cached_similar_book_ids
        contributions(limit: 3) { author { name } }
        featured_book_series { position series { name } }
      }
    }
  `, { slug });

  const book = data.books[0];
  if (!book) return null;

  // If the similar books fail, the page still works without them.
  let similar = [];
  try {
    similar = await similarBooks(book.cached_similar_book_ids);
  } catch (error) {
    console.error("Similar books failed:", error.message);
  }

  const series = book.featured_book_series;
  return {
    title: book.title,
    subtitle: book.subtitle,
    slug: book.slug,
    authors: [...new Set(book.contributions.map(c => c.author?.name).filter(Boolean))],
    cover: book.image?.url || null,
    description: book.description || "",
    pages: book.pages,
    releaseDate: book.release_date,
    year: book.release_year,
    rating: book.rating ? Number(book.rating) : null,
    ratingsCount: book.ratings_count,
    readers: book.users_count,
    readCount: book.users_read_count,
    series: series?.series?.name ? { name: series.series.name, position: series.position } : null,
    genres: tagList(book.cached_tags, "Genre"),
    moods: tagList(book.cached_tags, "Mood"),
    tags: tagList(book.cached_tags, "Tag"),
    warnings: tagList(book.cached_tags, "Content Warning"),
    similar,
    hardcoverLink: "https://hardcover.app/books/" + book.slug
  };
}

app.get("/api/book/:slug", async (req, res) => {
  const slug = String(req.params.slug || "").trim().slice(0, 200);
  if (!slug) return res.status(400).json({ error: "No book given" });

  try {
    // Your own books come first, so your edits always win.
    const own = await ownBookBySlug(slug);
    if (own) return res.json({ book: own });

    const book = await remember("book:" + slug, 360, () => bookDetails(slug));
    if (!book) return res.status(404).json({ error: "Book not found" });
    res.json({ book });
  } catch (error) {
    console.error("Book page failed:", error.message);
    res.status(502).json({ error: "Couldn't load this book right now" });
  }
});

// =====================================================================
// Tropebound's own books (stored in your Supabase database)
// =====================================================================

// Turn a row from the books table into what the pages expect.
function ownBookCard(row) {
  return {
    title: row.title,
    slug: row.slug,
    author: row.authors?.[0] || "Unknown author",
    cover: row.cover_url || null,
    rating: null,
    readers: null,
    year: row.release_date ? Number(row.release_date.slice(0, 4)) : null,
    own: true
  };
}

async function ownBookBySlug(slug) {
  if (!db) return null;
  const { data: row, error } = await db.from("books").select("*").eq("slug", slug).maybeSingle();
  if (error) {
    console.error("Own book lookup failed:", error.message);
    return null;
  }
  if (!row) return null;

  // If the book is linked to Hardcover, borrow its "similar books" shelf.
  let similar = [];
  if (row.hardcover_slug) {
    try {
      const hc = await remember("book:" + row.hardcover_slug, 360, () => bookDetails(row.hardcover_slug));
      similar = hc?.similar || [];
    } catch (error) {
      console.error("Similar books for own book failed:", error.message);
    }
  }

  return {
    title: row.title,
    subtitle: row.subtitle,
    slug: row.slug,
    authors: row.authors || [],
    cover: row.cover_url,
    description: row.description || "",
    pages: row.pages,
    releaseDate: row.release_date,
    year: row.release_date ? Number(row.release_date.slice(0, 4)) : null,
    rating: null,
    ratingsCount: null,
    readers: null,
    readCount: null,
    series: row.series_name ? { name: row.series_name, position: row.series_position } : null,
    genres: row.genres || [],
    moods: row.moods || [],
    tags: row.tropes || [],
    warnings: [],
    similar,
    hardcoverLink: row.hardcover_slug ? "https://hardcover.app/books/" + row.hardcover_slug : null,
    own: true
  };
}

// Own books matching a search, for the top of the "All books" page.
async function ownShelf(by, q) {
  if (!db || !q) return [];
  try {
    let query = db.from("books").select("*").limit(12);
    if (by === "trope") query = query.contains("tropes", [q.toLowerCase()]);
    else if (by === "title") query = query.ilike("title", `%${q.replace(/[%_]/g, "")}%`);
    else return [];
    const { data, error } = await query;
    if (error) throw error;
    return data.map(ownBookCard);
  } catch (error) {
    console.error("Own shelf failed:", error.message);
    return [];
  }
}

app.get("/api/library/latest", async (req, res) => {
  if (!db) return res.json({ books: [] });
  const { data, error } = await db.from("books").select("*")
    .order("created_at", { ascending: false }).limit(12);
  if (error) {
    console.error("Latest own books failed:", error.message);
    return res.json({ books: [] });
  }
  res.json({ books: data.map(ownBookCard) });
});

// =====================================================================
// Accounts
// =====================================================================

// The two public values the browser needs to talk to Supabase.
// (The publishable key is meant to be public; the secret key never is.)
app.get("/api/config", (req, res) => {
  res.json(supabaseReady
    ? { configured: true, url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY }
    : { configured: false });
});

// Read one value from inside a sign-in token (it's three base64 parts joined by dots).
function tokenClaim(accessToken, name) {
  try {
    return JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString())[name];
  } catch {
    return null;
  }
}

// Who is making this request? Supabase checks the token is real and not expired.
async function currentUser(req) {
  if (!db) return null;
  const header = req.headers.authorization || "";
  const accessToken = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!accessToken) return null;
  const { data, error } = await db.auth.getUser(accessToken);
  if (error || !data?.user) return null;
  return { user: data.user, aal: tokenClaim(accessToken, "aal") };
}

function isAdminUser(user) {
  return Boolean(
    ADMIN_EMAIL &&
    user.email?.toLowerCase() === ADMIN_EMAIL &&
    user.email_confirmed_at // the email must really be yours
  );
}

app.get("/api/me", async (req, res) => {
  const who = await currentUser(req);
  if (!who) return res.status(401).json({ error: "Please sign in." });
  res.json({ email: who.user.email, isAdmin: isAdminUser(who.user), aal: who.aal });
});

// Delete your own account for good.
app.post("/api/account/delete", async (req, res) => {
  const who = await currentUser(req);
  if (!who) return res.status(401).json({ error: "Please sign in." });
  const { error } = await db.auth.admin.deleteUser(who.user.id);
  if (error) {
    console.error("Account delete failed:", error.message);
    return res.status(500).json({ error: "Couldn't delete the account. Please try again." });
  }
  res.json({ deleted: true });
});

// =====================================================================
// Admin panel (only for ADMIN_EMAIL, and only after two-step verification)
// =====================================================================

async function requireAdmin(req, res, next) {
  if (!db) return res.status(503).json({ error: "Supabase isn't set up yet." });
  const who = await currentUser(req);
  if (!who) return res.status(401).json({ error: "Please sign in." });
  if (!isAdminUser(who.user)) return res.status(403).json({ error: "This is for the site's admin only." });
  if (who.aal !== "aal2") {
    return res.status(403).json({ error: "Please confirm your two-step code first.", needsTwoStep: true });
  }
  req.user = who.user;
  next();
}

// ---------- Cleaning what comes in from forms and CSV files ----------
function textOrNull(value, max = 500) {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, max) : null;
}

function listFrom(value, lower = false) {
  const items = Array.isArray(value) ? value : String(value ?? "").split(/[;|,]/);
  const clean = items.map(item => String(item).trim()).filter(Boolean)
    .map(item => (lower ? item.toLowerCase() : item).slice(0, 80));
  return [...new Set(clean)].slice(0, 30);
}

function numberOrNull(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function dateOrNull(value) {
  const text = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (/^\d{4}$/.test(text)) return text + "-01-01";
  return null;
}

function urlOrNull(value) {
  const text = textOrNull(value, 1000);
  return text && /^https?:\/\//i.test(text) ? text : null;
}

function cleanBook(input) {
  const pages = numberOrNull(input.pages);
  return {
    title: textOrNull(input.title, 300),
    subtitle: textOrNull(input.subtitle, 300),
    authors: listFrom(input.authors ?? input.author),
    isbn: textOrNull(String(input.isbn ?? "").replace(/[^0-9Xx]/g, ""), 13),
    description: textOrNull(input.description, 20000),
    cover_url: urlOrNull(input.cover_url ?? input.cover),
    pages: pages ? Math.round(pages) : null,
    release_date: dateOrNull(input.release_date ?? input.published),
    series_name: textOrNull(input.series_name ?? input.series, 200),
    series_position: numberOrNull(input.series_position),
    genres: listFrom(input.genres),
    tropes: listFrom(input.tropes, true),
    moods: listFrom(input.moods, true),
    hardcover_slug: textOrNull(input.hardcover_slug, 200)
  };
}

function slugify(text) {
  return String(text).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "book";
}

// Make a web address name for the book that no other book has yet.
async function uniqueSlug(book) {
  const base = slugify(book.title + (book.authors[0] ? " " + book.authors[0] : ""));
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const { data } = await db.from("books").select("id").eq("slug", slug).maybeSingle();
    if (!data) return slug;
  }
  return `${base}-${Date.now()}`;
}

// ---------- Filling in details from Hardcover ----------
async function hardcoverSearch(q, perPage = 5) {
  const data = await askHardcover(`
    query ($q: String!) {
      search(query: $q, query_type: "Book", per_page: ${perPage}, page: 1) { results }
    }
  `, { q });
  return (data.search.results?.hits || []).map(hit => ({
    slug: hit.document.slug,
    title: hit.document.title,
    author: hit.document.author_names?.[0] || "",
    year: hit.document.release_year,
    cover: hit.document.image?.url || null
  })).filter(book => book.slug);
}

function hardcoverToBook(hc) {
  return {
    title: hc.title,
    subtitle: hc.subtitle,
    authors: hc.authors,
    description: hc.description,
    cover_url: hc.cover,
    pages: hc.pages,
    release_date: hc.releaseDate,
    series_name: hc.series?.name || null,
    series_position: hc.series?.position ?? null,
    genres: hc.genres,
    tropes: hc.tags.map(tag => tag.toLowerCase()),
    moods: hc.moods.map(mood => mood.toLowerCase()),
    hardcover_slug: hc.slug
  };
}

// Your values win; Hardcover only fills the gaps.
function fillGaps(mine, theirs) {
  const result = { ...mine };
  for (const [key, value] of Object.entries(cleanBook(theirs))) {
    const empty = result[key] === null || (Array.isArray(result[key]) && result[key].length === 0);
    if (empty) result[key] = value;
  }
  return result;
}

app.get("/api/admin/lookup", requireAdmin, async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 120);
  if (q.length < 2) return res.json({ results: [] });
  try {
    res.json({ results: await hardcoverSearch(q) });
  } catch (error) {
    console.error("Admin lookup failed:", error.message);
    res.status(502).json({ error: "Couldn't search Hardcover right now." });
  }
});

app.get("/api/admin/hardcover/:slug", requireAdmin, async (req, res) => {
  try {
    const hc = await remember("book:" + req.params.slug, 360, () => bookDetails(req.params.slug));
    if (!hc) return res.status(404).json({ error: "Not found on Hardcover." });
    res.json({ book: cleanBook(hardcoverToBook(hc)) });
  } catch (error) {
    console.error("Admin Hardcover details failed:", error.message);
    res.status(502).json({ error: "Couldn't get that book from Hardcover." });
  }
});

// ---------- Listing, adding, editing and deleting your books ----------
app.get("/api/admin/books", requireAdmin, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const q = String(req.query.q || "").trim().replace(/[%_]/g, "").slice(0, 100);
  const perPage = 25;

  let query = db.from("books").select("*", { count: "exact" })
    .order("created_at", { ascending: false })
    .range((page - 1) * perPage, page * perPage - 1);
  if (q) query = query.ilike("title", `%${q}%`);

  const { data, error, count } = await query;
  if (error) {
    console.error("Admin list failed:", error.message);
    return res.status(500).json({ error: "Couldn't load your books. Did you create the books table?" });
  }
  res.json({ books: data, total: count, page, perPage });
});

app.post("/api/admin/books", requireAdmin, async (req, res) => {
  const book = cleanBook(req.body || {});
  if (!book.title) return res.status(400).json({ error: "Every book needs a title." });
  book.slug = await uniqueSlug(book);

  const { data, error } = await db.from("books").insert(book).select().single();
  if (error) {
    console.error("Add book failed:", error.message);
    return res.status(500).json({ error: "Couldn't save the book: " + error.message });
  }
  res.json({ book: data });
});

app.put("/api/admin/books/:id", requireAdmin, async (req, res) => {
  const book = cleanBook(req.body || {});
  if (!book.title) return res.status(400).json({ error: "Every book needs a title." });
  book.updated_at = new Date().toISOString();

  const { data, error } = await db.from("books").update(book).eq("id", req.params.id).select().single();
  if (error) {
    console.error("Edit book failed:", error.message);
    return res.status(500).json({ error: "Couldn't save the changes: " + error.message });
  }
  res.json({ book: data });
});

app.delete("/api/admin/books/:id", requireAdmin, async (req, res) => {
  const { error } = await db.from("books").delete().eq("id", req.params.id);
  if (error) {
    console.error("Delete book failed:", error.message);
    return res.status(500).json({ error: "Couldn't delete the book." });
  }
  res.json({ deleted: true });
});

// ---------- CSV import (the page sends a few rows at a time) ----------
async function findExisting(book) {
  if (book.isbn) {
    const { data } = await db.from("books").select("id").eq("isbn", book.isbn).maybeSingle();
    if (data) return data;
  }
  const { data } = await db.from("books").select("id, authors").ilike("title", book.title.replace(/[%_]/g, ""));
  const firstAuthor = book.authors[0]?.toLowerCase();
  return (data || []).find(row =>
    !firstAuthor || (row.authors || []).some(name => name.toLowerCase() === firstAuthor)
  ) || null;
}

app.post("/api/admin/import", requireAdmin, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 10) : [];
  const fill = req.body?.fill !== false;
  const results = [];

  for (const row of rows) {
    let book = cleanBook(row);
    if (!book.title) {
      results.push({ title: "(no title)", status: "skipped", message: "No title in this row." });
      continue;
    }

    try {
      // Fill missing details from Hardcover, matching by ISBN first, then title and author.
      const needsMore = !book.description || !book.cover_url || book.tropes.length === 0;
      if (fill && needsMore) {
        const search = book.isbn || `${book.title} ${book.authors[0] || ""}`.trim();
        const match = (await hardcoverSearch(search, 1))[0];
        if (match) {
          const hc = await remember("book:" + match.slug, 360, () => bookDetails(match.slug));
          if (hc) book = fillGaps(book, hardcoverToBook(hc));
        }
      }

      const existing = await findExisting(book);
      if (existing) {
        book.updated_at = new Date().toISOString();
        const { error } = await db.from("books").update(book).eq("id", existing.id);
        if (error) throw error;
        results.push({ title: book.title, status: "updated" });
      } else {
        book.slug = await uniqueSlug(book);
        const { error } = await db.from("books").insert(book);
        if (error) throw error;
        results.push({ title: book.title, status: "added", slug: book.slug });
      }
    } catch (error) {
      console.error("Import row failed:", error.message);
      results.push({ title: book.title, status: "error", message: error.message });
    }
  }

  res.json({ results });
});

// ---------- Start ----------
app.listen(PORT, () => {
  if (!token) console.warn("No Hardcover token found. Add it to the .env file.");
  if (!supabaseReady) console.warn("Supabase isn't set up yet, so accounts and the admin panel are off. Add its keys to .env.");
  if (supabaseReady && !ADMIN_EMAIL) console.warn("No ADMIN_EMAIL in .env, so nobody can open the admin panel.");
  console.log(`Tropebound is running at http://localhost:${PORT}`);
});
