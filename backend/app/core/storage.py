"""Private file storage. Files are stored under random names outside any web root and are only
served through authorized endpoints."""

from __future__ import annotations

import asyncio
import hashlib
import re
import secrets
from datetime import UTC, datetime
from pathlib import Path

from app.config import get_settings


def safe_filename(name: str) -> str:
    name = name.replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r"[^A-Za-z0-9._ -]", "_", name).strip(" .")
    return name[:200] or "file"


def _root() -> Path:
    root = get_settings().storage_dir
    root.mkdir(parents=True, exist_ok=True)
    return root


async def save_bytes(kind: str, filename: str, data: bytes) -> tuple[str, str]:
    """Returns (relative_path, sha256)."""
    ext = Path(safe_filename(filename)).suffix.lower()[:10]
    now = datetime.now(UTC)
    rel = Path(kind) / f"{now:%Y}" / f"{now:%m}" / f"{secrets.token_hex(16)}{ext}"
    path = _root() / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    await asyncio.to_thread(path.write_bytes, data)
    return str(rel), hashlib.sha256(data).hexdigest()


def resolve(rel_path: str) -> Path:
    root = _root().resolve()
    path = (root / rel_path).resolve()
    if root not in path.parents:
        raise PermissionError("path escapes storage root")
    return path


async def read_bytes(rel_path: str) -> bytes:
    return await asyncio.to_thread(resolve(rel_path).read_bytes)
