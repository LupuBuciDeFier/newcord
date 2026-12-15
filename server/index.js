require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const db = require('./db');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_ORIGIN || '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const safeName = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    cb(null, safeName);
  }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

const limiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 5000,
  max: Number(process.env.RATE_LIMIT_MAX_MSGS) || 8,
  standardHeaders: true,
  legacyHeaders: false
});

app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*' }));
app.use(express.json());
app.use(limiter);
app.use('/uploads', express.static(uploadsDir));

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Token lipsă' });

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Token invalid' });
    req.user = user;
    next();
  });
}

function requireRole(roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Acces interzis pentru rolul tău' });
    }
    next();
  };
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'newcord-server' });
});

app.post('/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username și parolă obligatorii' });
  }

  db.get('SELECT * FROM users WHERE username = ?', [username], (err, user) => {
    if (err) return res.status(500).json({ error: 'Eroare bază de date' });
    if (!user) return res.status(401).json({ error: 'Credențiale greșite' });

    const valid = bcrypt.compareSync(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Credențiale greșite' });

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      token,
      user: { id: user.id, username: user.username, role: user.role }
    });
  });
});

app.get('/messages', authenticateToken, (req, res) => {
  db.all('SELECT * FROM messages ORDER BY id DESC LIMIT 100', [], (err, rows) => {
    if (err) return res.status(500).json({ error: 'Eroare la citirea mesajelor' });
    res.json(rows.reverse());
  });
});

app.post('/upload', authenticateToken, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Niciun fișier încărcat' });
  const fileUrl = `/uploads/${req.file.filename}`;
  res.json({ url: fileUrl, name: req.file.originalname });
});

app.get('/scripts', authenticateToken, requireRole(['OWNER', 'ADMIN', 'VIP']), (req, res) => {
  db.all('SELECT * FROM scripts ORDER BY id DESC', [], (err, rows) => {
    if (err) return res.status(500).json({ error: 'Eroare la citirea scripturilor' });
    res.json(rows);
  });
});

app.post('/scripts', authenticateToken, requireRole(['OWNER', 'ADMIN']), (req, res) => {
  const { name, code } = req.body || {};
  if (!name || !code) return res.status(400).json({ error: 'Nume și cod obligatorii' });

  const createdAt = Date.now();
  db.run(
    'INSERT INTO scripts (name, code, created_by, created_at) VALUES (?, ?, ?, ?)',
    [name, code, req.user.username, createdAt],
    function (err) {
      if (err) return res.status(500).json({ error: 'Eroare la salvarea scriptului' });
      res.status(201).json({ id: this.lastID, name, code, created_by: req.user.username, created_at: createdAt });
    }
  );
});

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Autentificare necesară'));
  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) return next(new Error('Token invalid'));
    socket.user = decoded;
    next();
  });
});

io.on('connection', (socket) => {
  console.log(`Conectat: ${socket.user.username} (${socket.user.role})`);

  socket.on('chat:message', (payload) => {
    const content = typeof payload?.content === 'string' ? payload.content.trim() : '';
    const attachmentUrl = typeof payload?.attachmentUrl === 'string' ? payload.attachmentUrl : null;
    if (!content && !attachmentUrl) return;

    db.get('SELECT muted_until, role FROM users WHERE id = ?', [socket.user.id], (err, row) => {
      if (err) return;
      const now = Date.now();
      if (row?.muted_until && row.muted_until > now) {
        return socket.emit('chat:error', { error: 'Ești pe mute temporar.' });
      }

      const role = row?.role || socket.user.role;
      if (role === 'SPAMMER' && content.length > 200) {
        return socket.emit('chat:error', { error: 'Limita de caractere pentru rolul tău este 200.' });
      }

      db.run(
        'INSERT INTO messages (user_id, username, role, content, attachment_url, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [socket.user.id, socket.user.username, role, content, attachmentUrl, now],
        function (insertErr) {
          if (insertErr) return;
          io.emit('chat:message', {
            id: this.lastID,
            user_id: socket.user.id,
            username: socket.user.username,
            role,
            content,
            attachment_url: attachmentUrl,
            created_at: now
          });
        }
      );
    });
  });

  socket.on('mod:mute', ({ targetUsername, seconds = 60 }) => {
    if (!['OWNER', 'ADMIN'].includes(socket.user.role)) return;
    const until = Date.now() + Number(seconds) * 1000;
    db.run('UPDATE users SET muted_until = ? WHERE username = ?', [until, targetUsername], () => {
      io.emit('mod:notice', { message: `${targetUsername} a primit mute ${seconds}s.` });
    });
  });

  socket.on('disconnect', () => {
    console.log(`Deconectat: ${socket.user.username}`);
  });
});

server.listen(PORT, () => {
  console.log(`Newcord server rulează pe http://localhost:${PORT}`);
});
