// Facilitator page: shows current standings (read-only, polled) and a
// confirm-gated, access-code-gated reset that wipes every player.

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str || "";
  return div.innerHTML;
}

function renderLeaderboard(players) {
  const list = document.getElementById("leaderboardList");
  const empty = document.getElementById("emptyState");
  list.innerHTML = "";
  if (!players.length) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  players.forEach((p, i) => {
    const li = document.createElement("li");
    li.innerHTML = `
      <span class="lb-rank">${i + 1}.</span>
      <span class="lb-name">${escapeHtml(p.name)}</span>
      <span class="lb-progress">${p.cells_solved}/${p.total_cells}</span>
      ${p.finished ? '<span class="lb-badge">done</span>' : ""}
      <span class="lb-score">${p.score}</span>
    `;
    list.appendChild(li);
  });
}

async function pollLeaderboard() {
  try {
    const res = await fetch("/api/leaderboard");
    if (!res.ok) return;
    const data = await res.json();
    renderLeaderboard(data.players);
  } catch (err) {
    // silent — retries next tick
  }
}

pollLeaderboard();
setInterval(pollLeaderboard, 2000);

document.getElementById("resetBtn").addEventListener("click", async () => {
  const accessCode = document.getElementById("accessCode").value;
  const statusEl = document.getElementById("resetStatus");

  if (!accessCode) {
    statusEl.textContent = "Enter the access code first.";
    statusEl.className = "form-status error";
    return;
  }

  const confirmed = window.confirm(
    "This clears every current player and score so the next cohort starts fresh. This cannot be undone. Continue?"
  );
  if (!confirmed) return;

  try {
    const res = await fetch("/api/facilitator/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access_code: accessCode }),
    });
    if (!res.ok) {
      const err = await res.json();
      statusEl.textContent = err.detail || "Something went wrong.";
      statusEl.className = "form-status error";
      return;
    }
    const data = await res.json();
    statusEl.textContent = `Reset complete — cleared ${data.cleared_count} player(s). Ready for the next cohort.`;
    statusEl.className = "form-status ok";
    pollLeaderboard();
  } catch (err) {
    statusEl.textContent = "Network error: " + err;
    statusEl.className = "form-status error";
  }
});
