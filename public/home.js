// ================= Parts of the home page =================
const searchForm = document.getElementById("search-form");
const searchBy = document.getElementById("search-by");
const searchInput = document.getElementById("search");
const chipsBox = document.getElementById("trope-chips");
const trendingGrid = document.getElementById("trending");
const trendingNote = document.getElementById("trending-note");
const comingSection = document.getElementById("coming-section");
const comingGrid = document.getElementById("coming");
const cfBox = document.getElementById("coverflow");
const cfCaption = document.getElementById("cf-caption");

// Searching from the home page opens the "All books" page.
function goToBrowse(by, q) {
  location.href = "browse.html?" + new URLSearchParams({ by, q });
}

searchForm.addEventListener("submit", event => {
  event.preventDefault();
  const q = searchInput.value.trim();
  if (q) goToBrowse(searchBy.value, q);
});

makeChips(chipsBox, trope => goToBrowse("trope", trope));

// ================= The 3D carousel =================
let cfBooks = [];
let cfIndex = 0;
let tiltX = 0;
let tiltY = 0;

function buildCoverflow(books) {
  cfBooks = books;
  cfBox.innerHTML = "";
  books.forEach((book, i) => {
    const item = document.createElement("div");
    item.className = "cf-item";
    item.innerHTML = coverHTML(book);
    item.addEventListener("click", () => {
      if (wasDragged) return;
      if (i === cfIndex) location.href = bookPageUrl(book);
      else goTo(i);
    });
    cfBox.appendChild(item);
  });
  if (books.length) goTo(0);
}

function goTo(index) {
  if (cfBooks.length === 0) return;
  // Wrap around: before the first book comes the last, after the last comes the first.
  const count = cfBooks.length;
  cfIndex = ((index % count) + count) % count;
  tiltX = 0;
  tiltY = 0;
  updateCoverflow();

  const book = cfBooks[cfIndex];
  cfCaption.innerHTML = `
    <h3>${escapeHTML(book.title)}</h3>
    <p>${escapeHTML(book.author)}</p>
    <p class="meta">${escapeHTML(metaLine(book))}</p>
  `;
}

function updateCoverflow() {
  const spacing = cfBox.clientWidth < 500 ? 70 : 115;
  const count = cfBox.children.length;
  [...cfBox.children].forEach((item, i) => {
    // How far this book is from the front one, going the short way round the circle.
    let offset = i - cfIndex;
    if (offset > count / 2) offset -= count;
    if (offset < -count / 2) offset += count;
    const distance = Math.abs(offset);

    // A book jumping from one end to the other moves instantly, so it doesn't fly across.
    const previous = Number(item.dataset.offset);
    if (!Number.isNaN(previous) && Math.abs(offset - previous) > 1) {
      item.style.transition = "none";
      requestAnimationFrame(() => requestAnimationFrame(() => (item.style.transition = "")));
    }
    item.dataset.offset = offset;
    item.classList.toggle("active", offset === 0);
    item.style.opacity = distance > 4 ? 0 : 1;
    item.style.pointerEvents = distance > 4 ? "none" : "auto";
    item.style.zIndex = 100 - distance;

    if (offset === 0) {
      item.style.transform = `translateZ(40px) rotateX(${tiltX}deg) rotateY(${tiltY}deg)`;
    } else {
      const x = offset * spacing + Math.sign(offset) * 60;
      const turn = offset > 0 ? -45 : 45;
      item.style.transform = `translateX(${x}px) translateZ(${-distance * 120}px) rotateY(${turn}deg)`;
    }
  });
}

// Drag or swipe to move through the books.
let dragStartX = null;
let wasDragged = false;

cfBox.addEventListener("pointerdown", event => {
  dragStartX = event.clientX;
  wasDragged = false;
  cfBox.classList.add("dragging");
});

window.addEventListener("pointermove", event => {
  if (dragStartX === null) return;
  const moved = event.clientX - dragStartX;
  if (Math.abs(moved) > 60) {
    goTo(cfIndex + (moved < 0 ? 1 : -1));
    dragStartX = event.clientX;
    wasDragged = true;
  }
});

window.addEventListener("pointerup", () => {
  dragStartX = null;
  cfBox.classList.remove("dragging");
});

// The front cover tilts toward your mouse.
cfBox.addEventListener("pointermove", event => {
  if (dragStartX !== null || cfBooks.length === 0) return;
  const box = cfBox.getBoundingClientRect();
  tiltY = ((event.clientX - box.left) / box.width - 0.5) * 18;
  tiltX = -((event.clientY - box.top) / box.height - 0.5) * 14;
  updateCoverflow();
});

cfBox.addEventListener("pointerleave", () => {
  tiltX = 0;
  tiltY = 0;
  updateCoverflow();
});

// Sideways trackpad swipes.
let wheelLocked = false;
cfBox.addEventListener("wheel", event => {
  if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
  event.preventDefault();
  if (wheelLocked) return;
  wheelLocked = true;
  setTimeout(() => (wheelLocked = false), 300);
  goTo(cfIndex + (event.deltaX > 0 ? 1 : -1));
}, { passive: false });

// Arrow keys and round buttons.
cfBox.addEventListener("keydown", event => {
  if (event.key === "ArrowRight") goTo(cfIndex + 1);
  if (event.key === "ArrowLeft") goTo(cfIndex - 1);
});
document.getElementById("cf-prev").addEventListener("click", () => goTo(cfIndex - 1));
document.getElementById("cf-next").addEventListener("click", () => goTo(cfIndex + 1));
window.addEventListener("resize", updateCoverflow);

// ================= Load the home page =================
async function loadHome() {
  try {
    const [week, month] = await Promise.all([
      getJSON("/api/trending?period=week"),
      getJSON("/api/trending?period=month")
    ]);
    buildCoverflow(week.books.slice(0, 15));
    showGrid(trendingGrid, month.books.slice(0, 18));
    trendingNote.textContent = "The fiction Hardcover readers have been finishing lately";
  } catch (error) {
    trendingNote.textContent = "Couldn't load books. Is the server running? Check the terminal.";
  }

  try {
    const coming = await getJSON("/api/coming-soon");
    coming.books.forEach(book => (book.comingSoon = true));
    showGrid(comingGrid, coming.books);
    comingSection.hidden = coming.books.length === 0;
  } catch (error) {
    comingSection.hidden = true;
  }
}

// Books you've added yourself in the admin panel.
async function loadOwnBooks() {
  try {
    const { books } = await getJSON("/api/library/latest");
    if (!books.length) return;
    showGrid(document.getElementById("own-books"), books);
    document.getElementById("own-section").hidden = false;
  } catch {
    // No own books yet, or Supabase isn't set up: just leave the section hidden.
  }
}

loadHome();
loadOwnBooks();
