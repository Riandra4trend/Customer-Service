from __future__ import annotations

from typing import Any


class AppError(Exception):
    """Expected, client-facing error with a stable machine-readable code."""

    def __init__(self, status: int, code: str, message: str, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}


def not_found(what: str) -> AppError:
    return AppError(404, "not_found", f"{what} not found")


def forbidden(message: str = "You are not allowed to perform this action") -> AppError:
    return AppError(403, "forbidden", message)


def conflict(message: str, code: str = "conflict") -> AppError:
    return AppError(409, code, message)


def bad_request(message: str, code: str = "bad_request") -> AppError:
    return AppError(400, code, message)
