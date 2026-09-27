"""Malware scanning via clamd (INSTREAM). Skipped — and recorded as skipped — when not configured."""

from __future__ import annotations

import asyncio
import struct
from dataclasses import dataclass

from app.config import get_settings


@dataclass
class ScanResult:
    status: str  # clean|infected|skipped|error
    detail: str = ""


async def scan_bytes(data: bytes) -> ScanResult:
    s = get_settings()
    if not s.clamav_host:
        return ScanResult("skipped", "No scanner configured (set CLAMAV_HOST)")
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(s.clamav_host, s.clamav_port), 5)
        writer.write(b"zINSTREAM\0")
        for i in range(0, len(data), 65536):
            chunk = data[i:i + 65536]
            writer.write(struct.pack(">I", len(chunk)) + chunk)
        writer.write(struct.pack(">I", 0))
        await writer.drain()
        reply = (await asyncio.wait_for(reader.read(4096), 60)).decode(errors="replace").strip("\0 \n")
        writer.close()
        if reply.endswith("OK"):
            return ScanResult("clean", reply)
        if "FOUND" in reply:
            return ScanResult("infected", reply)
        return ScanResult("error", reply)
    except Exception as exc:
        return ScanResult("error", f"{type(exc).__name__}: {exc}")
