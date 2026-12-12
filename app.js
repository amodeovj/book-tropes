// Your list of books. Each book has a title, an author and some tropes.
const books = [
  {
    title: "The Hunger Games",
    author: "Suzanne Collins",
    tropes: ["chosen one", "found family"]
  },
  {
    title: "Pride and Prejudice",
    author: "Jane Austen",
    tropes: ["enemies to lovers"]
  },
  {
    title: "Gone Girl",
    author: "Gillian Flynn",
    tropes: ["unreliable narrator"]
  },
  {
    title: "The House in the Cerulean Sea",
    author: "TJ Klune",
    tropes: ["found family"]
  }
];

// Find the empty results box on the page.
const results = document.getElementById("results");

// Show every book on the page, now with a spot for its cover.
function showBooks(list) {
  results.innerHTML = "";
  for (const book of list) {
    const card = document.createElement("div");
    card.className = "book";
    card.innerHTML = `
      <img class="cover" alt="Cover of ${book.title}">
      <div>
        <h3>${book.title}</h3>
        <p>by ${book.author}</p>
        <p>Tropes: ${book.tropes.join(", ")}</p>
      </div>
    `;
    results.appendChild(card);
    loadCover(book, card.querySelector(".cover"));
  }
}

// Ask Open Library for the book's cover, then show it.
async function loadCover(book, img) {
  // Only ask once per book; after that, reuse what we found.
  if (!book.cover) {
    const url = "https://openlibrary.org/search.json?title=" +
      encodeURIComponent(book.title) +
      "&author=" + encodeURIComponent(book.author) +
      "&limit=1";
    try {
      const response = await fetch(url);
      const data = await response.json();
      const coverId = data.docs[0]?.cover_i;
      book.cover = coverId
        ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg`
        : "none";
    } catch (error) {
      book.cover = "none";
    }
  }

  if (book.cover === "none") {
    img.remove();
  } else {
    img.src = book.cover;
  }
}

showBooks(books);

// Find the search bar and the dropdown on the page.
const searchInput = document.getElementById("search");
const tropeSelect = document.getElementById("trope-select");

// Keep only the books that match what the reader typed or picked.
function filterBooks(text) {
  const wanted = text.toLowerCase().trim();

  // If nothing is typed or picked, show every book.
  if (wanted === "") {
    showBooks(books);
    return;
  }

  const matches = books.filter(book =>
    book.tropes.some(trope => trope.includes(wanted))
  );

  if (matches.length === 0) {
    results.innerHTML = "<p>No books found with that trope yet.</p>";
  } else {
    showBooks(matches);
  }
}

// Every time the reader types a letter, filter the books.
searchInput.addEventListener("input", () => {
  tropeSelect.value = "";
  filterBooks(searchInput.value);
});

// Every time the reader picks from the dropdown, filter the books.
tropeSelect.addEventListener("change", () => {
  searchInput.value = "";
  filterBooks(tropeSelect.value);
});