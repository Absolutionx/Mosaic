// A line in place of a page's content (nothing to show, couldn't load, log in first), with a button that does
// something about it. action: { label, run }
export function noteWithAction(text, action = null) {
  const wrap = document.createElement("div");
  wrap.className = "browse-following-note";
  const p = document.createElement("p");
  p.textContent = text;
  wrap.appendChild(p);
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hub-btn";
    b.textContent = action.label;
    b.addEventListener("click", action.run);
    wrap.appendChild(b);
  }
  return wrap;
}
