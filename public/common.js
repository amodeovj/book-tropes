// Code shared by both pages: book cards, chips and helpers.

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

function coverHTML(book) {
  return book.cover
    ? `<img class="cover" src="${book.cover}" alt="Cover of ${book.title}" loading="lazy">`
    : `<div class="cover no-cover">${book.title}</div>`;
}

function makeCard(book) {
  const card = document.createElement("a");
  card.className = "book";
  card.href = book.link;
  card.target = "_blank";
  card.rel = "noopener";
  card.innerHTML = `
    ${coverHTML(book)}
    <div class="book-info">
      <h3>${book.title}</h3>
      <p>${book.author}</p>
      <p class="meta">${metaLine(book)}</p>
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