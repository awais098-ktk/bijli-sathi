# Bijli Sathi — بجلی ساتھی

Voice-first electricity helper for ordinary IESCO customers.
Speak (or type) the reference number from a bill → confirm → see the bill.
No accounts, no passwords; bill data lives on the customer's phone.

## Layout

| Folder | What |
|---|---|
| `backend/` | Stateless FastAPI service — IESCO portal fetch → sanitize → strict-schema extraction. No database. |
| `app/` | React + Vite UI; wrapped by Capacitor into the Android app (`app/android/`). |
| `render.yaml` | Backend deploy blueprint (Render free tier). |
| `.github/workflows/` | GitHub Actions — builds the APK; tags publish Releases. |

## Local dev

```bash
# backend  → http://127.0.0.1:8100
cd backend && ./.venv/Scripts/python -m uvicorn app.main:app --port 8100

# frontend → http://127.0.0.1:5180  (proxies /api → :8100)
cd app && npm run dev
```

`backend/.env` needs `OPENAI_API_KEY`, `OPENAI_MODEL`, `IESCO_LOOKUP_ENABLED=true` — see `backend/.env.example`.

## Deploy (Phase 0)

1. **Backend → Render**: New → Blueprint → this repo. When asked, paste
   `OPENAI_API_KEY` / `OPENAI_MODEL` (same values as `backend/.env`).
   Free tier sleeps after 15 min idle — first request wakes it (~1 min).
   Note the URL, e.g. `https://bijli-sathi-api.onrender.com`.
2. **Repo variable**: GitHub → Settings → Secrets and variables → Actions →
   Variables → `BACKEND_URL` = that URL.
3. **APK**: every push to `main` builds `app-debug.apk` (Artifacts on the run).
   To publish a shareable link: `git tag v0.1.0 && git push origin v0.1.0`
   → the APK lands on a GitHub Release.
4. **Install**: open the Release on the phone → download APK → allow
   "install unknown apps" once.

## Notes

- IESCO renumbered consumers: printed-bill numbers resolve to the new format
  automatically via iesco.com.pk's official mapping (no captcha on that step).
- The PITC portal shows a captcha — the app displays it and the **customer**
  reads/answers it (voice or typing); nothing is bypassed.
- The debug APK is debug-signed — fine for pilots; Play-Store-style release
  signing comes later with a real keystore.
