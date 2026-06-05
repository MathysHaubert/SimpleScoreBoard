const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
const db = new Database('/data/scores.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    score INTEGER NOT NULL DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    points INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id INTEGER NOT NULL,
    player_name TEXT NOT NULL,
    delta INTEGER NOT NULL,
    score_after INTEGER NOT NULL,
    rule_label TEXT,
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/scores', (req, res) => {
  const rows = db.prepare('SELECT * FROM players ORDER BY score DESC').all();
  res.json(rows);
});

app.post('/api/scores', (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name required' });
  try {
    db.prepare('INSERT INTO players (name, score) VALUES (?, 0) ON CONFLICT(name) DO NOTHING').run(name.trim());
    const row = db.prepare('SELECT * FROM players WHERE name = ?').get(name.trim());
    res.json(row);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.patch('/api/scores/:id', (req, res) => {
  const { delta, rule_label, note } = req.body;
  if (typeof delta !== 'number') return res.status(400).json({ error: 'delta must be number' });

  const update = db.prepare(
    'UPDATE players SET score = score + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *'
  );
  const insertHistory = db.prepare(
    'INSERT INTO history (player_id, player_name, delta, score_after, rule_label, note) VALUES (?, ?, ?, ?, ?, ?)'
  );

  const row = db.transaction(() => {
    const updated = update.get(delta, req.params.id);
    if (!updated) return null;
    insertHistory.run(
      updated.id,
      updated.name,
      delta,
      updated.score,
      rule_label || null,
      note && note.trim() ? note.trim() : null
    );
    return updated;
  })();

  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(row);
});

app.delete('/api/scores/:id', (req, res) => {
  db.prepare('DELETE FROM players WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/rules', (req, res) => {
  res.json(db.prepare('SELECT * FROM rules ORDER BY id ASC').all());
});

app.post('/api/rules', (req, res) => {
  const { label, points } = req.body;
  if (!label || !label.trim()) return res.status(400).json({ error: 'Label required' });
  if (typeof points !== 'number' || !Number.isInteger(points))
    return res.status(400).json({ error: 'points must be integer' });
  const row = db.prepare('INSERT INTO rules (label, points) VALUES (?, ?) RETURNING *').get(label.trim(), points);
  res.json(row);
});

app.delete('/api/rules/:id', (req, res) => {
  db.prepare('DELETE FROM rules WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/history', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  const player_id = req.query.player_id;
  let rows;
  if (player_id) {
    rows = db.prepare(
      'SELECT * FROM history WHERE player_id = ? ORDER BY id DESC LIMIT ?'
    ).all(player_id, limit);
  } else {
    rows = db.prepare('SELECT * FROM history ORDER BY id DESC LIMIT ?').all(limit);
  }
  // Group consecutive entries for same player within 5 minutes
  const grouped = [];
  for (const row of rows) {
    const prev = grouped[grouped.length - 1];
    const samePlayer = prev && prev.player_id === row.player_id;
    const closeInTime = prev && (new Date(prev.created_at) - new Date(row.created_at)) < 5 * 60 * 1000;
    if (samePlayer && closeInTime) {
      prev.delta += row.delta;
      prev.score_after = prev.score_after; // keep latest (first in DESC order)
      prev.count = (prev.count || 1) + 1;
    } else {
      grouped.push({ ...row, count: 1 });
    }
  }
  res.json(grouped);
});

function purgeOldHistory() {
  const deleted = db.prepare(
    "DELETE FROM history WHERE created_at < datetime('now', '-14 days')"
  ).run();
  if (deleted.changes > 0) console.log(`Purged ${deleted.changes} old history entries`);
}

purgeOldHistory();
setInterval(purgeOldHistory, 6 * 60 * 60 * 1000); // every 6h

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Scoreboard on :${PORT}`));
