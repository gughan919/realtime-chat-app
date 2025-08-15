# Real-Time Chat App (Server)

Stack: **Node.js**, **Express**, **Socket.IO**, **JWT**, **AWS S3 (SDK v3)**, **MongoDB (optional)**

## Setup

1) Install dependencies
```bash
cd server
npm install
cp .env.example .env
```
2) Configure `.env`
- `JWT_SECRET`: set a strong secret
- `CLIENT_ORIGIN`: e.g., `http://localhost:5173`
- **Optional DB**: set `MONGODB_URI` or leave empty for in-memory store
- **AWS S3**: set region, bucket, and credentials

3) Run
```bash
npm run dev
```

## API
- `POST /api/auth/register` `{ username, password }`
- `POST /api/auth/login` `{ username, password }`
- `GET /api/users` (Bearer token) → list of other users
- `GET /api/messages/:peer` (Bearer token) → conversation history
- `POST /api/upload` (multipart/form-data with `file`) → `{ url, key }`

## Socket.IO Events
- Client auth via `io({ auth: { token } })`
- `private-message` `{ to, text?, fileUrl? }` → emits to both peers
- `presence` `[ "userA", "userB", ... ]`
- `read-receipt` `{ peer }`
- `mark-read` `{ peer }`

**Security Note:** Uploads are stored `private` in S3 by default. For production, generate **signed URLs** for access or use a CDN with proper access control.
