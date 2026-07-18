"""
Basics4AI — Sudoku Expert Rules Challenge
===========================================
Every child plays their own copy of the same partially-filled Sudoku board
(6 blank cells) on their own device. Each attempt at a blank cell is checked
server-side against real Sudoku rules (no duplicate in the same row, column,
or 3x3 box) — never against a hidden answer key. This is intentional and
mathematically guaranteed to work for this specific puzzle: every one of the
6 blank cells is uniquely forced by its own row or column alone once the
other 75 clues are in place, so any wrong digit is guaranteed to collide
with an existing clue somewhere in its row/column/box. See PROJECT_STATUS.md
for the verification.

Scoring per cell (not per raw attempt):
  +1  solved on the first attempt
   0  solved after 1+ wrong attempts (no extra penalty for extra tries)
  -1  currently wrong, not yet corrected
   0  not yet attempted
Total score is the live sum across all 6 cells, recomputed after every
attempt — this is what makes a wrong-then-corrected cell net back to 0
instead of staying negative.

Scoring and puzzle state are authoritative server-side (in-memory) so the
shared live leaderboard can't be spoofed by editing client-side state.
Non-research demo: only a first name/nickname is collected, ephemeral,
nothing persisted beyond the current server process.
"""
from __future__ import annotations

import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

BASE_DIR = Path(__file__).resolve().parent

app = FastAPI(title="Basics4AI Sudoku Expert Rules Challenge")
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")

# ---------------------------------------------------------------------
# The puzzle: 75 fixed clues + 6 blanks the children fill in.
# Solved and verified by hand (see PROJECT_STATUS.md) — kept here only
# as a comment for reference; runtime validation never reads it.
#   (0,5)=8  (1,1)=3  (1,4)=9  (1,8)=2  (2,2)=2  (8,0)=9
# ---------------------------------------------------------------------
FIXED_BOARD = [
    [7, 9, 4, 2, 3, None, 1, 6, 5],
    [5, None, 6, 1, None, 4, 8, 7, None],
    [8, 1, None, 7, 6, 5, 3, 4, 9],
    [1, 7, 5, 8, 4, 2, 6, 9, 3],
    [3, 6, 8, 9, 7, 1, 5, 2, 4],
    [4, 2, 9, 6, 5, 3, 7, 8, 1],
    [2, 8, 7, 5, 1, 9, 4, 3, 6],
    [6, 4, 1, 3, 2, 7, 9, 5, 8],
    [None, 5, 3, 4, 8, 6, 2, 1, 7],
]
BLANK_CELLS = [(0, 5), (1, 1), (1, 4), (1, 8), (2, 2), (8, 0)]
BLANK_KEYS = [f"{r},{c}" for r, c in BLANK_CELLS]

RULES_TEXT = [
    "Each ROW (left to right) must contain the numbers 1-9, with no repeats.",
    "Each COLUMN (top to bottom) must contain the numbers 1-9, with no repeats.",
    "Each 3×3 BOX (outlined in bold) must contain the numbers 1-9, with no repeats.",
]

# In-memory only — this is a short, ephemeral, non-research classroom
# activity, so a server restart mid-session just means rejoining is
# acceptable; no disk persistence is used.
_players: dict[str, dict] = {}


def _new_cell_state():
    return {"value": None, "solved": False, "attempts": 0}


def _cell_score(cell: dict) -> int:
    if cell["solved"]:
        return 1 if cell["attempts"] == 1 else 0
    return -1 if cell["attempts"] > 0 else 0


def _total_score(player: dict) -> int:
    return sum(_cell_score(player["cells"][k]) for k in BLANK_KEYS)


def _effective_board(player: dict):
    """The 75 fixed clues plus this player's own solved cells so far."""
    board = [row[:] for row in FIXED_BOARD]
    for (r, c), key in zip(BLANK_CELLS, BLANK_KEYS):
        cell = player["cells"][key]
        if cell["solved"]:
            board[r][c] = cell["value"]
    return board


def _find_violations(board, r: int, c: int, value: int) -> list[str]:
    violations = []
    if any(board[r][cc] == value for cc in range(9) if cc != c):
        violations.append("row")
    if any(board[rr][c] == value for rr in range(9) if rr != r):
        violations.append("column")
    br, bc = (r // 3) * 3, (c // 3) * 3
    for rr in range(br, br + 3):
        for cc in range(bc, bc + 3):
            if (rr, cc) != (r, c) and board[rr][cc] == value:
                violations.append("box")
                break
        else:
            continue
        break
    return violations


def _public_board():
    """Fixed board with None left as None — the frontend renders blanks as inputs."""
    return FIXED_BOARD


def _leaderboard_entry(player_id: str, player: dict) -> dict:
    solved_count = sum(1 for k in BLANK_KEYS if player["cells"][k]["solved"])
    return {
        "player_id": player_id,
        "name": player["name"],
        "score": _total_score(player),
        "cells_solved": solved_count,
        "total_cells": len(BLANK_KEYS),
        "finished": player["finished_at"] is not None,
        "finished_at": player["finished_at"],
    }


def _sort_key(entry: dict):
    # Highest score first; among ties, finished players rank by how fast
    # they finished; still-playing ties fall back to how close they are.
    return (
        -entry["score"],
        0 if entry["finished"] else 1,
        entry["finished_at"] or "",
        -entry["cells_solved"],
    )


def _check_code(access_code: str):
    expected = os.environ.get("FACILITATOR_ACCESS_CODE")
    if not expected:
        raise HTTPException(
            500,
            "Server is missing FACILITATOR_ACCESS_CODE — ask the site admin to set it.",
        )
    if access_code != expected:
        raise HTTPException(401, "Incorrect access code.")


# ---------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------

@app.get("/")
def serve_index():
    return FileResponse(BASE_DIR / "static" / "index.html")


@app.get("/leaderboard")
def serve_leaderboard_page():
    return FileResponse(BASE_DIR / "static" / "leaderboard.html")


@app.get("/facilitator")
def serve_facilitator_page():
    return FileResponse(BASE_DIR / "static" / "facilitator.html")


class JoinBody(BaseModel):
    name: str


@app.post("/api/join")
def join(body: JoinBody):
    name = body.name.strip()[:40]
    if not name:
        raise HTTPException(400, "Please enter a name.")
    player_id = uuid.uuid4().hex[:12]
    _players[player_id] = {
        "name": name,
        "cells": {k: _new_cell_state() for k in BLANK_KEYS},
        "joined_at": datetime.now(timezone.utc).isoformat(),
        "finished_at": None,
    }
    return JSONResponse({
        "player_id": player_id,
        "name": name,
        "board": _public_board(),
        "blank_cells": BLANK_CELLS,
        "rules": RULES_TEXT,
        "score": 0,
    })


@app.get("/api/state")
def get_state(player_id: str):
    player = _players.get(player_id)
    if not player:
        raise HTTPException(404, "Unknown player — please rejoin.")
    return JSONResponse({
        "player_id": player_id,
        "name": player["name"],
        "board": _public_board(),
        "blank_cells": BLANK_CELLS,
        "rules": RULES_TEXT,
        "cells": player["cells"],
        "score": _total_score(player),
        "finished": player["finished_at"] is not None,
    })


class AttemptBody(BaseModel):
    player_id: str
    row: int
    col: int
    value: int


@app.post("/api/attempt")
def attempt(body: AttemptBody):
    player = _players.get(body.player_id)
    if not player:
        raise HTTPException(404, "Unknown player — please rejoin.")

    key = f"{body.row},{body.col}"
    if key not in player["cells"]:
        raise HTTPException(400, "That square isn't one you can fill in.")
    if not (1 <= body.value <= 9):
        raise HTTPException(400, "Enter a number from 1 to 9.")

    cell = player["cells"][key]
    if cell["solved"]:
        return JSONResponse({
            "correct": True, "already_solved": True,
            "score": _total_score(player), "violations": [],
            "finished": player["finished_at"] is not None,
        })

    board = _effective_board(player)
    violations = _find_violations(board, body.row, body.col, body.value)
    cell["attempts"] += 1

    correct = not violations
    if correct:
        cell["solved"] = True
        cell["value"] = body.value
        if all(player["cells"][k]["solved"] for k in BLANK_KEYS):
            player["finished_at"] = datetime.now(timezone.utc).isoformat()

    return JSONResponse({
        "correct": correct,
        "already_solved": False,
        "violations": violations,
        "score": _total_score(player),
        "finished": player["finished_at"] is not None,
    })


@app.get("/api/leaderboard")
def leaderboard():
    entries = [_leaderboard_entry(pid, p) for pid, p in _players.items()]
    entries.sort(key=_sort_key)
    return JSONResponse({"players": entries})


class ResetBody(BaseModel):
    access_code: str


@app.post("/api/facilitator/reset")
def facilitator_reset(body: ResetBody):
    """Wipes every current player and the live leaderboard, for the next
    cohort to start fresh. Access-code gated since this is destructive —
    it discards every currently-playing child's in-progress score."""
    _check_code(body.access_code)
    cleared_count = len(_players)
    _players.clear()
    return JSONResponse({"ok": True, "cleared_count": cleared_count})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 9000)))
