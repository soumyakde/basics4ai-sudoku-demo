// Standalone projector view — just polls and renders the leaderboard, no
// game controls. Meant to be left open on a screen at the front of the room.

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str || "";
  return div.innerHTML;
}

function render(players) {
  const list = document.getElementById("leaderboardList");
  const empty = document.getElementById("emptyState");
  if (!players.length) {
    list.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  list.innerHTML = "";
  players.forEach((p, i) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <span class="p-rank">${i + 1}</span>
      <span class="p-name">${escapeHtml(p.name)}</span>
      <span class="p-progress">${p.cells_solved}/${p.total_cells} solved</span>
      ${p.finished ? '<span class="p-badge">finished</span>' : ""}
      <span class="p-score">${p.score}</span>
    `;
    list.appendChild(li);
  });
}

async function poll() {
  try {
    const res = await fetch("/api/leaderboard");
    if (!res.ok) return;
    const data = await res.json();
    render(data.players);
  } catch (err) {
    // silent — retries next tick
  }
}

poll();
setInterval(poll, 2000);
