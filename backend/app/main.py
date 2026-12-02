"""Bijli Sathi backend — a stateless service.

Two jobs: fetch a customer's IESCO bill by reference number (portal fetch →
sanitize → strict-schema AI extraction), and (from Phase 1) parse voice
transcripts into structured intents. It keeps no user accounts and no database;
bill data lives on the customer's own phone.
"""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import routes

app = FastAPI(title="Bijli Sathi API", version="0.1.0")

# The Android app and the Vite dev server call this API directly; it is a
# public, rate-limited, read-only service holding no credentials of its own.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

app.include_router(routes.router)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "service": "bijli-sathi", "version": "0.1.0"}
