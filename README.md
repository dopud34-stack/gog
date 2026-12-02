# Gilded Knight Online

2D browser soulslike with online **co-op boss fights** and **PvP**. One Node.js service on Railway serves the game, the accounts API, the real-time match server and the database connection, so **one link = the whole game**.

```
public/   the game (HTML/JS, unchanged client + config.js set to same-origin)
server/   Express + Socket.IO + PostgreSQL backend
test/     52 automated tests (npm test)
```

## Deploy on Railway (about 10 minutes)

1. **GitHub**: create a repo and push this folder (the `package.json` must be at the repo root).
   ```
   git remote add origin https://github.com/YOUR_NAME/YOUR_REPO.git
   git push -u origin main
   ```
2. **Railway** → *New Project* → *Deploy from GitHub repo* → pick the repo.
3. **Database**: in the project click *+ New* → *Database* → *Add PostgreSQL*.
4. Open the game service → **Variables** and add:
   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (use the "Add reference" button) |
   | `NODE_ENV` | `production` |
   | `ADMIN_USERNAMES` | your own username, so you get the report/ban panel (optional) |
   | `SESSION_SECRET` | optional; generated and stored in the database if omitted |
5. **Settings → Networking → Generate Domain**. That link is your game. Share it.
6. Check `https://YOUR-LINK/health` shows `{"ok":true}`.

Every `git push` to `main` redeploys automatically. Tables are created automatically on first start.

**Keep the service at 1 replica** (lobbies live in memory).

## Playing online
Register / sign in → *Online* → create a lobby (co-op or PvP) → share the 6-letter code or the invite link → everyone picks a champion and presses Ready → host presses Start. A match needs **2–4 players**. PvP needs players on both teams. Dropped players have 30 s to rejoin their slot.

## Local run
```
npm install
npm start          # http://localhost:3000 (in-memory database unless DATABASE_URL is set)
npm test
```

## CrazyGames build
Set `serverUrl` in `public/config.js` to your Railway https link (or test with `?server=https://...`).

## Balance
All hero/boss numbers are in `server/sim/data.js`.
