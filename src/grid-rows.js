// A collapsed section (Home's rows, Continue where you left off, a channel on the Videos tab) shows whole rows: how
// many cards fit on one depends on the window's width and Settings > Appearance > Card size, and a fixed number of
// cards left a gap at the end of the last row, or one card alone on a row of its own.

// how many columns a laid-out grid has (0 while it isn't on screen)
function columnsOf(grid) {
  if (!grid.clientWidth) return 0;
  return getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
}

// keeps grid to full rows, hiding the cards past them: minRows of them, or more until minCards are shown. the last
// row is only left part-full when there are no more cards. onFit(shown) after each fit.
// the grid should hold more cards than are wanted (MAX_FIT is enough for any width)
export const MAX_FIT = 60;
export function fitFullRows(grid, { minRows = 1, minCards = 0, onFit } = {}) {
  let last = "";
  const fit = () => {
    const cols = columnsOf(grid);
    if (!cols) return;
    const rows = Math.max(minRows, Math.ceil(minCards / cols));
    const cards = [...grid.children];
    const shown = Math.min(cards.length, rows * cols);
    const key = `${cards.length}:${shown}`;
    if (key === last) return; // hiding cards changes the grid's height, which lands back here
    last = key;
    cards.forEach((c, i) => { c.style.display = i < shown ? "" : "none"; });
    onFit?.(shown);
  };
  // first when it's put on screen (before it's painted), then as the window or the card size changes
  if ("ResizeObserver" in window) new ResizeObserver(fit).observe(grid);
}
