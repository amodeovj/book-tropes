// ================= Parts of the "All books" page =================
const searchBy = document.getElementById("search-by");
const searchInput = document.getElementById("search");
const sortSelect = document.getElementById("sort");
const chipsBox = document.getElementById("trope-chips");
const sectionTitle = document.getElementById("section-title");
const sectionNote = document.getElementById("section-note");
const results = document.getElementById("results");
const pagination = document.getElementById("pagination");

const SORT_NAMES = {
  popular: "most popular first",
  rating: "highest rated first",
  newest: "newest first"
};

const PLACEHOLDERS = {
  trope: "Search a trope… found family, slow burn, dragons",
  author: "Search an author… Robert Jordan, Rebecca Yarros",
  title: "Search a title or series… The Wheel of Time"
};

// Read the search from the address bar, e.g. browse.html?by=author&q=robert+jordan
const params = new URLSearchParams(location.search);
const state = {
  by: PLACEHOLDERS[params.get("by")] ? params.get("by") : "trope",
  q: (params.get("q") || params.get("trope") || "").toLowerCase().trim(),
  sort: SORT_NAMES[params.get("sort")] ? params.get("sort") : "popular",
  page: Math.max(1, parseInt(params.get("page")) || 1)
};

searchBy.value = state.by;
searchInput.value = state.q;
searchInput.placeholder = PLACEHOLDERS[state.by];
sortSelect.value = state.sort;

let searchTimer;
let latestRequest = 0;

// Capitalise each word, e.g. "robert jordan" -> "Robert Jordan".
function nameCase(text) {
  return text.replace(/(^|\s)\S/g, letter => letter.toUpperCase());
}

// Keep the address bar in step, so searches can be bookmarked or shared.
function updateAddress() {
  const query = new URLSearchParams();
  if (state.q) {
    query.set("by", state.by);
    query.set("q", state.q);
  }
  if (state.sort !== "popular") query.set("sort", state.sort);
  if (state.page > 1) query.set("page", state.page);
  const text = query.toString();
  history.replaceState(null, "", text ? "?" + text : location.pathname);
}

function titleFor(data) {
  if (!state.q) return "All books";
  if (state.by === "author") return "Books by " + (data?.label || nameCase(state.q));
  if (state.by === "title") return `Titles matching "${state.q}"`;
  return `Books tagged "${state.q}"`;
}

async function loadBooks() {
  const requestId = ++latestRequest;
  updateAddress();
  highlightChip(chipsBox, state.by === "trope" ? state.q : "");

  sectionTitle.textContent = titleFor();
  sectionNote.textContent = "Pulling books from the shelves…";
  results.innerHTML = "";
  pagination.innerHTML = "";

  const query = new URLSearchParams({ by: state.by, q: state.q, sort: state.sort, page: state.page });

  try {
    const data = await getJSON("/api/books?" + query);
    if (requestId !== latestRequest) return;

    sectionTitle.textContent = titleFor(data);

    // Your own matching books, shown above the library results.
    const shelf = data.shelf || [];
    showGrid(document.getElementById("shelf"), shelf);
    document.getElementById("shelf-section").hidden = shelf.length === 0;

    if (data.books.length === 0) {
      sectionNote.textContent = state.page > 1
        ? "No more books here. Try an earlier page."
        : "No books found. Try different words, or search by something else.";
      if (state.page > 1) showPagination(state.page, false);
      return;
    }

    // If we know the total, we know the last page. If not, offer "Next" while books keep coming.
    const knownTotal = Boolean(data.total);
    const totalPages = knownTotal
      ? Math.max(state.page, Math.ceil(data.total / data.perPage))
      : (data.hasMore ? state.page + 1 : state.page);

    if (data.usedTextSearch) {
      sectionNote.textContent = `Closest matches for "${state.q}"`;
    } else {
      const count = knownTotal ? `${data.total.toLocaleString()} books · ` : "";
      sectionNote.textContent = count + SORT_NAMES[state.sort];
    }

    showGrid(results, data.books);
    showPagination(totalPages, knownTotal);
  } catch (error) {
    if (requestId === latestRequest) {
      sectionNote.textContent = "Couldn't load books. Check the terminal for errors.";
    }
  }
}

// ================= Page buttons: ← 1 2 3 … Last → =================
function pageList(page, total) {
  // Always show the current page with its neighbours,
  // at least three numbers, plus the first and last page.
  const start = Math.max(1, Math.min(page - 1, total - 2));
  const end = Math.min(total, Math.max(page + 1, 3));
  const pages = new Set([1, total]);
  for (let p = start; p <= end; p++) pages.add(p);

  const sorted = [...pages].filter(p => p >= 1 && p <= total).sort((a, b) => a - b);
  const list = [];
  sorted.forEach((p, i) => {
    const previous = sorted[i - 1];
    if (i > 0 && p - previous === 2) list.push(previous + 1); // fill a one-number gap
    else if (i > 0 && p - previous > 2) list.push("…");
    list.push(p);
  });
  return list;
}

function pageButton(label, target, disabled) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener("click", () => goToPage(target));
  return button;
}

function showPagination(totalPages, knownTotal) {
  pagination.innerHTML = "";
  const page = state.page;

  const buttons = document.createElement("div");
  buttons.className = "page-buttons";
  buttons.appendChild(pageButton("← Previous", page - 1, page === 1));

  for (const item of pageList(page, totalPages)) {
    if (item === "…") {
      const gap = document.createElement("span");
      gap.textContent = "…";
      buttons.appendChild(gap);
    } else {
      // The final page shows as "Last" instead of its number (only when we know it).
      const isLast = knownTotal && item === totalPages && totalPages > 3;
      const button = pageButton(isLast ? "Last" : item, item, false);
      button.classList.add("page-num");
      if (isLast) button.title = "Page " + totalPages.toLocaleString();
      if (item === page) button.classList.add("current");
      buttons.appendChild(button);
    }
  }

  buttons.appendChild(pageButton("Next →", page + 1, page >= totalPages));
  pagination.append(buttons);
}

function goToPage(page) {
  state.page = page;
  loadBooks();
  sectionTitle.scrollIntoView({ behavior: "smooth" });
}

// ================= Search, sort and chips =================
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = searchInput.value.toLowerCase().trim();
    if (q && q.length < 3) return;
    state.q = q;
    state.page = 1;
    loadBooks();
  }, 500);
});

searchBy.addEventListener("change", () => {
  state.by = searchBy.value;
  searchInput.placeholder = PLACEHOLDERS[state.by];
  state.page = 1;
  if (state.q) loadBooks();
  searchInput.focus();
});

sortSelect.addEventListener("change", () => {
  state.sort = sortSelect.value;
  state.page = 1;
  loadBooks();
});

// Chips are tropes: clicking one picks it, clicking it again clears it.
makeChips(chipsBox, trope => {
  const clearing = state.by === "trope" && state.q === trope;
  state.by = "trope";
  state.q = clearing ? "" : trope;
  searchBy.value = "trope";
  searchInput.placeholder = PLACEHOLDERS.trope;
  searchInput.value = state.q;
  state.page = 1;
  loadBooks();
});

loadBooks();
