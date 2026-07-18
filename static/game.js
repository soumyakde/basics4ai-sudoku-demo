// Sudoku game controller: join flow, board rendering, select-cell-then-
// pick-digit input, server-validated attempts, live leaderboard polling.
// All scoring/validation is authoritative server-side — this file only
// renders what the server returns and submits attempts.

let playerId = localStorage.getItem("sudoku_player_id");
let selectedCell = null; // [row, col] or null
let boardData = null;    // 9x9 array, null at blank positions
let blankCells = [];     // [[r,c], ...]
let cellsState = {};     // key "r,c" -> {value, solved, attempts}
let leaderboardTimer = null;

function cellKey(r, c) {
  return `${r},${c}`;
}
function isBlank(r, c) {
  return blankCells.some(([br, bc]) => br === r && bc === c);
}

// ---------------------------------------------------------------------
// Join / resume
// ---------------------------------------------------------------------

async function tryResume() {
  if (!playerId) return false;
  try {
    const res = await fetch(`/api/state?player_id=${encodeURIComponent(playerId)}`);
    if (!res.ok) {
      localStorage.removeItem("sudoku_player_id");
      playerId = null;
      return false;
    }
    const data = await res.json();
    boardData = data.board;
    blankCells = data.blank_cells;
    cellsState = data.cells;
    renderRules(data.rules);
    document.getElementById("myName").textContent = data.name;
    showGameScreen();
    renderBoard();
    renderDigitPicker();
    updateScoreDisplay(data.score);
    if (data.finished) showFinishedBanner(data.score);
    startLeaderboardPolling();
    return true;
  } catch (err) {
    return false;
  }
}

document.getElementById("joinBtn").addEventListener("click", async () => {
  const nameInput = document.getElementById("nameInput");
  const statusEl = document.getElementById("joinStatus");
  const name = nameInput.value.trim();
  if (!name) {
    statusEl.textContent = "Please enter a name first.";
    statusEl.className = "form-status error";
    return;
  }
  try {
    const res = await fetch("/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const err = await res.json();
      statusEl.textContent = err.detail || "Something went wrong.";
      statusEl.className = "form-status error";
      return;
    }
    const data = await res.json();
    playerId = data.player_id;
    localStorage.setItem("sudoku_player_id", playerId);
    boardData = data.board;
    blankCells = data.blank_cells;
    cellsState = {};
    for (const [r, c] of blankCells) cellsState[cellKey(r, c)] = { value: null, solved: false, attempts: 0 };
    renderRules(data.rules);
    document.getElementById("myName").textContent = data.name;
    showGameScreen();
    renderBoard();
    renderDigitPicker();
    updateScoreDisplay(0);
    startLeaderboardPolling();
  } catch (err) {
    statusEl.textContent = "Network error: " + err;
    statusEl.className = "form-status error";
  }
});

function showGameScreen() {
  document.getElementById("joinScreen").classList.add("hidden");
  document.getElementById("gameScreen").classList.remove("hidden");
}

// ---------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------

function renderRules(rules) {
  const list = document.getElementById("rulesList");
  list.innerHTML = "";
  for (const rule of rules) {
    const li = document.createElement("li");
    li.textContent = rule;
    list.appendChild(li);
  }
}

function renderBoard() {
  const boardEl = document.getElementById("board");
  boardEl.innerHTML = "";
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const cellEl = document.createElement("div");
      cellEl.className = "sudoku-cell";
      if (c === 2 || c === 5) cellEl.classList.add("border-right");
      if (r === 2 || r === 5) cellEl.classList.add("border-bottom");

      const blank = isBlank(r, c);
      if (blank) {
        cellEl.classList.add("blank");
        const state = cellsState[cellKey(r, c)];
        if (state.solved) {
          cellEl.classList.add("solved");
          cellEl.classList.remove("blank");
          cellEl.textContent = state.value;
        } else {
          if (selectedCell && selectedCell[0] === r && selectedCell[1] === c) {
            cellEl.classList.add("selected");
          }
          cellEl.textContent = "";
          cellEl.addEventListener("click", () => selectCell(r, c));
        }
      } else {
        cellEl.textContent = boardData[r][c];
      }
      boardEl.appendChild(cellEl);
    }
  }
}

function renderDigitPicker() {
  const picker = document.getElementById("digitPicker");
  picker.innerHTML = "";
  for (let d = 1; d <= 9; d++) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "digit-btn";
    btn.textContent = d;
    btn.disabled = !selectedCell;
    btn.addEventListener("click", () => submitAttempt(d));
    picker.appendChild(btn);
  }
}

function selectCell(r, c) {
  selectedCell = [r, c];
  clearFeedback();
  renderBoard();
  renderDigitPicker();
}

function clearFeedback() {
  const el = document.getElementById("moveFeedback");
  el.classList.remove("compliant", "noncompliant");
  el.textContent = "";
}

function updateScoreDisplay(score) {
  document.getElementById("myScore").textContent = score;
  const solvedCount = Object.values(cellsState).filter((s) => s.solved).length;
  document.getElementById("myProgress").textContent = `${solvedCount} / ${blankCells.length} squares solved`;
}

function showFinishedBanner(score) {
  const banner = document.getElementById("finishedBanner");
  banner.textContent = `🎉 You finished! Final score: ${score}. Watch the leaderboard to see how everyone else does.`;
  banner.classList.remove("hidden");
}

const RULE_MESSAGES = {
  row: "this row",
  column: "this column",
  box: "this 3×3 box",
};

// ---------------------------------------------------------------------
// Attempts
// ---------------------------------------------------------------------

async function submitAttempt(value) {
  if (!selectedCell) return;
  const [r, c] = selectedCell;
  try {
    const res = await fetch("/api/attempt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player_id: playerId, row: r, col: c, value }),
    });
    if (!res.ok) {
      const err = await res.json();
      const el = document.getElementById("moveFeedback");
      el.textContent = err.detail || "Something went wrong.";
      el.className = "move-feedback noncompliant";
      return;
    }
    const data = await res.json();
    const key = cellKey(r, c);
    cellsState[key].attempts += 1;

    const el = document.getElementById("moveFeedback");
    if (data.correct) {
      cellsState[key].solved = true;
      cellsState[key].value = value;
      el.textContent = "✓ Correct! That number follows every rule.";
      el.className = "move-feedback compliant";
      selectedCell = null;
    } else {
      const where = data.violations.map((v) => RULE_MESSAGES[v]).join(" and ");
      el.textContent = `✗ Not quite — the number ${value} already appears in ${where}. Try another number for this square.`;
      el.className = "move-feedback noncompliant";
    }

    renderBoard();
    renderDigitPicker();
    updateScoreDisplay(data.score);

    if (data.finished) showFinishedBanner(data.score);
  } catch (err) {
    const el = document.getElementById("moveFeedback");
    el.textContent = "Network error: " + err;
    el.className = "move-feedback noncompliant";
  }
}

// ---------------------------------------------------------------------
// Live leaderboard (polling)
// ---------------------------------------------------------------------

function renderLeaderboard(players) {
  const list = document.getElementById("leaderboardList");
  list.innerHTML = "";
  players.forEach((p, i) => {
    const li = document.createElement("li");
    const isMe = p.player_id === playerId;
    li.innerHTML = `
      <span class="lb-rank">${i + 1}.</span>
      <span class="lb-name${isMe ? " me" : ""}">${escapeHtml(p.name)}${isMe ? " (you)" : ""}</span>
      <span class="lb-progress">${p.cells_solved}/${p.total_cells}</span>
      ${p.finished ? '<span class="lb-badge">done</span>' : ""}
      <span class="lb-score">${p.score}</span>
    `;
    list.appendChild(li);
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str || "";
  return div.innerHTML;
}

async function pollLeaderboard() {
  try {
    const res = await fetch("/api/leaderboard");
    if (!res.ok) return;
    const data = await res.json();
    renderLeaderboard(data.players);
  } catch (err) {
    // silent — will retry on the next poll
  }
}

function startLeaderboardPolling() {
  pollLeaderboard();
  if (leaderboardTimer) clearInterval(leaderboardTimer);
  leaderboardTimer = setInterval(pollLeaderboard, 2000);
}

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------

tryResume();
