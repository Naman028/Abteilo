"""FastAPI application factory."""

import logging
import re
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from abteilo import accounts, admin, automations, assistant, assistant_context, graph, health, me, messages, oidc, overview, reports
from abteilo.ai.tools import TOOLS
from abteilo.config import get_settings
from abteilo.db import transaction
from abteilo.errors import AppError, app_error_handler, unhandled_error_handler, validation_error_handler
from abteilo.extract import MAX_ORIGINAL_BYTES
from abteilo.modules import documents, engineering, finance, hr, it, workflows
from abteilo.templates import DEPARTMENT_TEMPLATES, OWNER_TOOLS

MAX_BODY_BYTES = 2 * 1024 * 1024
# Document uploads carry a file of up to extract.MAX_ORIGINAL_BYTES plus the multipart form around it.
MAX_UPLOAD_BODY_BYTES = MAX_ORIGINAL_BYTES + 64 * 1024
_UPLOAD_PATH = re.compile(r"^/api/(departments/[^/]+/documents|documents/[^/]+/versions"
                          r"|assistant/files|assistant/projects/[^/]+/files|knowledge/projects/[^/]+/documents"
                          r"|messages/chats/[^/]+/messages|messages/vault/items)$")
# Every /api route lives on one of these routers; the security tests enumerate them from here.
API_ROUTERS = (me.router, engineering.router, finance.router, hr.router, it.router, documents.router,
               assistant.router, assistant_context.router, reports.router, admin.router, overview.router, graph.router,
               workflows.router, health.router, oidc.router, accounts.router, messages.router,
               automations.router)
log = logging.getLogger("abteilo.access")

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    # blob: only for the Messages preview: images and PDFs the page made from a fetched file, with a type it set.
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; frame-src 'self' blob:;"
                               " style-src 'self' 'unsafe-inline';"
                               " frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}

# The workflow editor runs people's Code nodes in this worker: it may evaluate code, and may reach nothing (no
# fetch, no imports), so the code works only on the items it is given.
WORKER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval'"


def _body_limit(path: str) -> int:
    return MAX_UPLOAD_BODY_BYTES if _UPLOAD_PATH.match(path) else MAX_BODY_BYTES


def _too_large(request_id: str | None) -> JSONResponse:
    return JSONResponse({"error": {"code": "PAYLOAD_TOO_LARGE", "message": "Request body too large.",
                                   "request_id": request_id}}, status_code=413)


class _BodyTooLarge(Exception):
    pass


class BodyLimit:
    """Counts the body bytes actually received, so a request without Content-Length (chunked) is bounded too.
    Past the limit it answers 413 itself, stops the read with an exception and drops whatever the app sends after."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        limit, seen, started, rejected = _body_limit(scope["path"]), 0, False, False

        async def limited_receive():
            nonlocal seen, rejected
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    if not started and not rejected:
                        rejected = True
                        await _too_large(scope.get("state", {}).get("request_id"))(scope, receive, send)
                    raise _BodyTooLarge()
            return message

        async def guarded_send(message):
            nonlocal started
            if rejected:
                return
            started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except _BodyTooLarge:
            if not rejected:
                raise


def _check_templates() -> None:
    """Fail fast at startup if a template names a tool that does not exist."""
    for template in DEPARTMENT_TEMPLATES.values():
        missing = set(template.tools) - TOOLS.keys()
        if missing:
            raise RuntimeError(f"Template {template.code} references unknown tools: {sorted(missing)}")
    if set(OWNER_TOOLS) - TOOLS.keys():
        raise RuntimeError("Owner workspace references unknown tools")


def create_app() -> FastAPI:
    """Build the FastAPI application: routers, error handlers, request-size limit, security headers and the built
    frontend."""
    settings = get_settings()
    _check_templates()
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    app = FastAPI(title="Abteilo", version="0.1.0", docs_url="/api/docs" if settings.is_development else None,
                  redoc_url=None, openapi_url="/api/openapi.json" if settings.is_development else None)

    app.add_exception_handler(AppError, app_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(Exception, unhandled_error_handler)
    app.add_middleware(BodyLimit)    # added first, so it runs inside request_context

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        request.state.request_id = uuid.uuid4().hex
        length = request.headers.get("content-length")
        if length is not None and (not length.isdigit() or int(length) > _body_limit(request.url.path)):
            return _too_large(request.state.request_id)
        start = time.monotonic()
        response = await call_next(request)
        for k, v in _SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        # Structured access log: method, path template-free path, status, duration. No bodies, no query strings.
        seconds = time.monotonic() - start
        log.info('{"request_id":"%s","method":"%s","path":"%s","status":%d,"ms":%d}', request.state.request_id,
                 request.method, request.url.path, response.status_code, int(seconds * 1000))
        health.observe_http(response.status_code, seconds)
        response.headers["X-Request-ID"] = request.state.request_id
        return response

    for router in API_ROUTERS:
        app.include_router(router)
    app.include_router(health.public_router)

    @app.get("/healthz", include_in_schema=False)
    def healthz():
        """Liveness: the process answers. Never touches the database."""
        return {"status": "ok"}

    @app.get("/readyz", include_in_schema=False)
    def readyz():
        """Readiness: 200 when the database answers, 503 otherwise (no error details)."""
        try:
            with transaction() as conn:
                conn.execute(text("SELECT 1"))
        except Exception:
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return {"status": "ready"}

    if settings.frontend_dist and Path(settings.frontend_dist).is_dir():
        dist = Path(settings.frontend_dist).resolve()
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            """Serve a built frontend file, or index.html for client-side routes. Unknown /api paths stay 404,
            and paths resolving outside the build folder are never served."""
            if path.startswith("api/"):
                return JSONResponse({"error": {"code": "NOT_FOUND", "message": "Not found."}}, status_code=404)
            candidate = (dist / path).resolve()
            if path and candidate.is_file() and candidate.is_relative_to(dist):
                if path == "workflow-worker.js":
                    return FileResponse(candidate, headers={"Content-Security-Policy": WORKER_CSP})
                return FileResponse(candidate)
            return FileResponse(dist / "index.html")

    return app


app = create_app()
