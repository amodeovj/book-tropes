// Tropebound's server: it keeps the Hardcover token secret,
// asks Hardcover for books, and gives them to the web pages.
require("dotenv").config();
const express = require("express");

const app = express();
const PORT = 3000;
const HARDCOVER_URL = "https://api.hardcover.app/v1/graphql";
const BOOKS_PER_PAGE = 24;

let token = (process.env.HARDCOVER_TOKEN || "").trim();
if (token && !token.startsWith("Bearer ")) token = "Bearer " + token;

app.use(express.static("public"));

// ---------- Talking to Hardcover ----------
async function askHardcover(query, variables = {}) {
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
    res.json({
      ...result,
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
    const book = await remember("book:" + slug, 360, () => bookDetails(slug));
    if (!book) return res.status(404).json({ error: "Book not found" });
    res.json({ book });
  } catch (error) {
    console.error("Book page failed:", error.message);
    res.status(502).json({ error: "Couldn't load this book right now" });
  }
});

// ---------- Start ----------
app.listen(PORT, () => {
  if (!token) console.warn("No Hardcover token found. Add it to the .env file.");
  console.log(`Tropebound is running at http://localhost:${PORT}`);
});
