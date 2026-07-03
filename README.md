# CloudVault — working MVP scaffold

A centralized cloud repository for uploading, organizing, versioning, searching,
and sharing project files. This is a runnable full-stack app with **zero external
dependencies** — no `npm install` required — so you can run it immediately and
swap in real cloud storage (S3 / Firebase) later.

## Run it

```bash
cd backend
node server.js
```

Then open **http://localhost:4000** in your browser. That's it — the backend
also serves the frontend, so there's nothing else to start.

## What's implemented (MVP scope from the SRS)

- **Auth** — signup/login with salted+hashed passwords (`crypto.scrypt`), token sessions
- **Projects** — create, edit, delete; public/private toggle
- **File upload with versioning** — re-uploading a filename creates v1, v2, v3… each kept on disk
- **Search** — by project name, description, tech tag, or filename
- **Sharing** — a rotatable share link (`/api/share/:token`) exposes a project read-only, no login needed
- **Activity log** — every create/upload/delete/settings-change is recorded per project
- **Responsive dashboard UI** — project grid, file table, drag-and-drop upload, activity feed

## How it's built

- `backend/server.js` — plain Node.js `http` server (no Express, no npm deps). Data
  lives in `backend/db.json` (auto-created on first run); uploaded file bytes live
  under `backend/uploads/<projectId>/`.
- `frontend/index.html` — single-file vanilla JS app (no React/build step needed
  to run it today). Talks to the backend over `fetch`.

## Swapping in real cloud storage later

`handleUploadFile` / `handleDownloadFile` in `server.js` are the only two
functions that touch the filesystem — replace their `fs.writeFileSync` /
`fs.createReadStream` calls with AWS S3 (`PutObjectCommand`/`GetObjectCommand`)
or Firebase Storage calls, and everything else (auth, versioning logic, search,
sharing, activity log) stays the same.

## Stretch goals (from the SRS, not yet built)

- Real-time collaboration / live notifications
- Role-based permissions (viewer / editor / admin per project)
- Public showcase page listing approved public projects
- True diff-based version history instead of full-file version stacking

## Notes

- `db.json` and `uploads/` are created fresh on first run and are already
  excluded from this package — nothing to reset before you start.
- Passwords are hashed, but there's no HTTPS/production hardening here — this
  is a local-dev scaffold, not a deployment-ready service.
