// ================= The book page =================
// The address says which book to show, e.g. book.html?slug=fourth-wing
const slug = new URLSearchParams(location.search).get("slug") || "";

const statusLine = document.getElementById("status");
const bookBox = document.getElementById("book");
const $ = id => document.getElementById(id);

// Make an element with some text. textContent keeps the text safe.
function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// A trope or genre chip that opens the "All books" page for it.
function tropeChip(name) {
  const chip = make("a", "chip", name);
  chip.href = "browse.html?" + new URLSearchParams({ by: "trope", q: name.toLowerCase() });
  return chip;
}

function fillChips(sectionId, boxId, names) {
  if (!names.length) return;
  for (const name of names) $(boxId).appendChild(tropeChip(name));
  $(sectionId).hidden = false;
}

// ---------- The back link goes back if you came from Tropebound ----------
$("back").addEventListener("click", event => {
  if (document.referrer.startsWith(location.origin)) {
    event.preventDefault();
    history.back();
  }
});

// ---------- Cover that tilts toward your mouse ----------
function showCover(book) {
  const wrap = $("cover-wrap");
  wrap.innerHTML = coverHTML(book);
  const cover = wrap.firstElementChild;
  cover.classList.add("book-cover");
  cover.loading = "eager";

  wrap.addEventListener("pointermove", event => {
    const box = wrap.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width - 0.5;
    const y = (event.clientY - box.top) / box.height - 0.5;
    cover.style.transform = `rotateY(${x * 16}deg) rotateX(${-y * 12}deg)`;
  });
  wrap.addEventListener("pointerleave", () => {
    cover.style.transform = "";
  });
}

// ---------- Numbers under the title ----------
function showStats(book) {
  const stats = [];
  if (book.rating) {
    const count = book.ratingsCount ? ` (${book.ratingsCount.toLocaleString()} ratings)` : "";
    stats.push("★ " + book.rating.toFixed(2) + count);
  }
  if (book.readers) stats.push(book.readers.toLocaleString() + " readers");
  if (book.pages) stats.push(book.pages.toLocaleString() + " pages");

  const today = new Date().toISOString().slice(0, 10);
  if (book.releaseDate && book.releaseDate > today) {
    const date = new Date(book.releaseDate + "T12:00:00");
    stats.push("Out " + date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }));
  } else if (book.year) {
    stats.push("Published " + book.year);
  }

  for (const text of stats) $("stats").appendChild(make("span", "stat", text));
}

// ---------- Description, folded if it's long ----------
function showDescription(text) {
  const box = $("description");
  const paragraphs = text.split(/\n\s*\n|\r\n\s*\r\n/).map(p => p.trim()).filter(Boolean);

  if (paragraphs.length === 0) {
    box.appendChild(make("p", "section-note", "No description yet."));
    return;
  }
  for (const paragraph of paragraphs) box.appendChild(make("p", "", paragraph));

  if (text.length > 700) {
    box.classList.add("folded");
    const button = $("read-more");
    button.hidden = false;
    button.addEventListener("click", () => {
      const folded = box.classList.toggle("folded");
      button.textContent = folded ? "Read more" : "Show less";
    });
  }
}

// ---------- Places to get the book ----------
function showReadLinks(book) {
  const search = encodeURIComponent(book.title + " " + (book.authors[0] || ""));
  const places = [
    ["Bookshop.org", "https://bookshop.org/search?keywords=" + search],
    ["Kobo", "https://www.kobo.com/search?query=" + search],
    ["Borrow on Open Library", "https://openlibrary.org/search?q=" + search]
  ];
  for (const [name, url] of places) {
    const link = make("a", "read-link", name + " ↗");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    $("read-links").appendChild(link);
  }
}

// ---------- Put it all on the page ----------
function showBook(book) {
  document.title = book.title + " · Tropebound";

  showCover(book);

  if (book.series) {
    const number = book.series.position ? ` · Book ${book.series.position}` : "";
    $("series").textContent = book.series.name + number;
    $("series").hidden = false;
  }

  $("title").textContent = book.title;
  if (book.subtitle) {
    $("subtitle").textContent = book.subtitle;
    $("subtitle").hidden = false;
  }
  $("authors").textContent = book.authors.length ? "by " + book.authors.join(", ") : "Unknown author";

  showStats(book);
  for (const genre of book.genres.slice(0, 6)) $("genres").appendChild(tropeChip(genre));
  showReadLinks(book);
  showDescription(book.description);

  fillChips("tags-section", "tags", book.tags);
  fillChips("moods-section", "moods", book.moods);

  if (book.warnings.length) {
    for (const warning of book.warnings) $("warnings").appendChild(make("span", "chip", warning));
    $("warnings-section").hidden = false;
  }

  if (book.similar.length) {
    showGrid($("similar"), book.similar);
    $("similar-section").hidden = false;
  }

  if (book.hardcoverLink) $("hardcover-link").href = book.hardcoverLink;
  else document.querySelector(".credit").hidden = true;

  statusLine.hidden = true;
  bookBox.hidden = false;
}

async function loadBook() {
  if (!slug) {
    statusLine.textContent = "No book picked. Go back and choose one.";
    return;
  }
  try {
    const response = await fetch("/api/book/" + encodeURIComponent(slug));
    if (response.status === 404) {
      statusLine.textContent = "We couldn't find that book.";
      return;
    }
    if (!response.ok) throw new Error("Server said " + response.status);
    const data = await response.json();
    showBook(data.book);
  } catch (error) {
    statusLine.textContent = "Couldn't load this book. Is the server running? Check the terminal.";
  }
}

loadBook();
