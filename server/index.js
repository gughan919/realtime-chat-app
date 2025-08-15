import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { Server } from 'socket.io';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import mime from 'mime-types';
import mongoose from 'mongoose';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN || '*', credentials: true }
});

// ====== DB (Mongo optional) ======
let useMongo = false;
let UserModel = null;
let MessageModel = null;

const userSchema = new mongoose.Schema({
  username: { type: String, unique: true },
  passwordHash: String
}, { timestamps: true });

const messageSchema = new mongoose.Schema({
  from: String,
  to: String,            // username for 1-1 chat, or group id if group
  isGroup: { type: Boolean, default: false },
  text: String,
  fileUrl: String,
  readBy: [String]       // usernames who read
}, { timestamps: true });

async function initDB() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.log('⚠️  No MONGODB_URI; using in-memory store.');
    return;
  }
  try {
    await mongoose.connect(uri);
    UserModel = mongoose.model('User', userSchema);
    MessageModel = mongoose.model('Message', messageSchema);
    useMongo = true;
    console.log('✅ MongoDB connected');
  } catch (e) {
    console.log('⚠️  MongoDB connection failed; falling back to in-memory store.', e.message);
  }
}
await initDB();

// In-memory fallback stores
const memory = {
  users: new Map(), // username -> { username, passwordHash }
  messages: []      // {from,to,isGroup,text,fileUrl,readBy,createdAt}
};

// ====== Security & Middleware ======
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*', credentials: true }));
app.use(express.json({ limit: '1mb' }));

const limiter = rateLimit({ windowMs: 60 * 1000, max: 120 });
app.use(limiter);

// ====== Auth Helpers ======
function signToken(username) {
  return jwt.sign({ username }, process.env.JWT_SECRET || 'devsecret', { expiresIn: '7d' });
}
function authMiddleware(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || 'devsecret');
    req.user = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// ====== AWS S3 ======
const s3 = new S3Client({
  region: process.env.AWS_REGION || 'ap-south-1',
  credentials: process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY ? {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  } : undefined
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }); // 10MB

// ====== Routes ======
app.get('/', (_, res) => res.send('Real-Time Chat API OK'));

app.post('/api/auth/register', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  const passwordHash = await bcrypt.hash(password, 10);
  try {
    if (useMongo) {
      const exists = await UserModel.findOne({ username });
      if (exists) return res.status(409).json({ error: 'username exists' });
      await UserModel.create({ username, passwordHash });
    } else {
      if (memory.users.has(username)) return res.status(409).json({ error: 'username exists' });
      memory.users.set(username, { username, passwordHash });
    }
    const token = signToken(username);
    res.json({ token, username });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });

  try {
    let user = null;
    if (useMongo) {
      user = await UserModel.findOne({ username });
    } else {
      user = memory.users.get(username);
    }
    if (!user) return res.status(404).json({ error: 'user not found' });
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'invalid credentials' });
    const token = signToken(username);
    res.json({ token, username });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/users', authMiddleware, async (req, res) => {
  try {
    let users = [];
    if (useMongo) {
      const docs = await UserModel.find({}, { username: 1, _id: 0 });
      users = docs.map(d => d.username);
    } else {
      users = Array.from(memory.users.keys());
    }
    users = users.filter(u => u !== req.user.username);
    res.json({ users });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/messages/:peer', authMiddleware, async (req, res) => {
  const peer = req.params.peer;
  try {
    let msgs = [];
    if (useMongo) {
      msgs = await MessageModel.find({
        isGroup: false,
        $or: [
          { from: req.user.username, to: peer },
          { from: peer, to: req.user.username }
        ]
      }).sort({ createdAt: 1 });
    } else {
      msgs = memory.messages.filter(m =>
        !m.isGroup &&
        ((m.from === req.user.username && m.to === peer) ||
         (m.from === peer && m.to === req.user.username))
      ).sort((a,b)=> new Date(a.createdAt) - new Date(b.createdAt));
    }
    res.json({ messages: msgs });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/upload', authMiddleware, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });
  const bucket = process.env.AWS_S3_BUCKET;
  if (!bucket) return res.status(500).json({ error: 'S3 bucket not configured' });

  const ext = mime.extension(req.file.mimetype) || 'bin';
  const key = `uploads/${req.user.username}/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;

  try {
    const cmd = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: req.file.buffer,
      ContentType: req.file.mimetype,
      ACL: 'private' // keep private; share via backend-generated signed URLs in production
    });
    await s3.send(cmd);
    // For simplicity we return the S3 object URL (requires appropriate bucket policy if public).
    const url = `https://${bucket}.s3.${process.env.AWS_REGION}.amazonaws.com/${key}`;
    res.json({ url, key });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ====== Presence and Messaging with Socket.IO ======
const onlineUsers = new Map(); // username -> socket.id
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('unauthorized'));
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || 'devsecret');
    socket.username = payload.username;
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});

io.on('connection', (socket) => {
  onlineUsers.set(socket.username, socket.id);
  io.emit('presence', Array.from(onlineUsers.keys()));

  socket.on('private-message', async (payload, cb) => {
    const { to, text, fileUrl } = payload;
    const msg = {
      from: socket.username,
      to,
      isGroup: false,
      text: text || '',
      fileUrl: fileUrl || null,
      readBy: [socket.username],
      createdAt: new Date().toISOString()
    };
    try {
      if (useMongo) {
        const saved = await MessageModel.create(msg);
        msg._id = saved._id.toString();
        msg.createdAt = saved.createdAt;
      } else {
        msg._id = Math.random().toString(36).slice(2);
        memory.messages.push(msg);
      }
      // Deliver to recipient if online
      const toSocket = onlineUsers.get(to);
      if (toSocket) io.to(toSocket).emit('private-message', msg);
      // Echo back to sender
      socket.emit('private-message', msg);
      cb && cb({ ok: true, id: msg._id });
    } catch (e) {
      cb && cb({ ok: false, error: e.message });
    }
  });

  socket.on('mark-read', async ({ peer }) => {
    try {
      if (useMongo) {
        await MessageModel.updateMany(
          { isGroup: false, from: peer, to: socket.username, readBy: { $ne: socket.username } },
          { $addToSet: { readBy: socket.username } }
        );
      } else {
        memory.messages.forEach(m => {
          if (!m.isGroup && m.from === peer && m.to === socket.username) {
            if (!m.readBy.includes(socket.username)) m.readBy.push(socket.username);
          }
        });
      }
      const fromSocket = onlineUsers.get(peer);
      if (fromSocket) io.to(fromSocket).emit('read-receipt', { peer: socket.username });
    } catch {}
  });

  socket.on('disconnect', () => {
    onlineUsers.delete(socket.username);
    io.emit('presence', Array.from(onlineUsers.keys()));
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`✅ Server listening on :${PORT}`);
});
