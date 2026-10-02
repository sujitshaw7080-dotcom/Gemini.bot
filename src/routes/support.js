const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/Auth2');
const db = require('../utils/db');
const { generateId } = require('../utils/helpers');

// User: list my tickets
router.get('/tickets', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT id, subject, status, priority, created_at, updated_at
    FROM support_tickets
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT 50
  `).all(req.user.id);
  res.json(rows);
});

// User: open ticket
router.post('/tickets', requireAuth, (req, res) => {
  const { subject, message } = req.body;
  if (!subject || !message) return res.status(400).json({ error: 'Subject and message required' });
  if (String(subject).length > 120) return res.status(400).json({ error: 'Subject too long' });
  if (String(message).length > 2000) return res.status(400).json({ error: 'Message too long' });

  // Limit open tickets
  const openCount = db.prepare(`
    SELECT COUNT(*) as c FROM support_tickets
    WHERE user_id = ? AND status IN ('OPEN','PENDING_USER','PENDING_STAFF')
  `).get(req.user.id).c;
  if (openCount >= 5) return res.status(400).json({ error: 'Too many open tickets. Wait for a reply.' });

  const id = generateId();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO support_tickets (id, user_id, subject, status, priority)
      VALUES (?, ?, ?, 'OPEN', 'NORMAL')
    `).run(id, req.user.id, subject.trim());
    db.prepare(`
      INSERT INTO support_messages (id, ticket_id, sender_type, sender_id, message)
      VALUES (?, ?, 'USER', ?, ?)
    `).run(generateId(), id, req.user.id, message.trim());
  })();

  res.json({ success: true, ticketId: id });
});

// User: ticket detail + messages
router.get('/tickets/:id', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  const messages = db.prepare(`
    SELECT id, sender_type, message, created_at FROM support_messages
    WHERE ticket_id = ? ORDER BY created_at ASC
  `).all(t.id);
  res.json({ ticket: t, messages });
});

// User: reply
router.post('/tickets/:id/reply', requireAuth, (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ error: 'Message required' });
  const t = db.prepare('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  if (t.status === 'CLOSED') return res.status(400).json({ error: 'Ticket is closed' });

  db.prepare(`
    INSERT INTO support_messages (id, ticket_id, sender_type, sender_id, message)
    VALUES (?, ?, 'USER', ?, ?)
  `).run(generateId(), t.id, req.user.id, message.trim());
  db.prepare(`
    UPDATE support_tickets SET status = 'OPEN', updated_at = datetime('now') WHERE id = ?
  `).run(t.id);

  res.json({ success: true });
});

module.exports = router;
