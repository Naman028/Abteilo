"""Background worker: embeds pending document versions, keeps the knowledge graph in step
with company records, suggests document relationships for review, applies chat retention, and re-reads the
model lists of the AI providers once a day.

Run as its own process (`python -m abteilo.worker`). Several copies are safe:
indexing writes are conditional on the version still being pending, graph
projection is idempotent and serialised per company by a row lock, extraction
candidates are unique per document version, and retention purges are idempotent
deletes of expired rows.
"""

import logging
import signal
import threading
import time

from abteilo.ai.discovery import refresh_all
from abteilo.graph_extraction import extract_all
from abteilo.health import heartbeat
from abteilo.graph_projection import project_all
from abteilo.indexer import index_all
from abteilo.retention import purge_all

INDEX_INTERVAL_SECONDS = 20
RETENTION_INTERVAL_SECONDS = 3600
MODEL_REFRESH_INTERVAL_SECONDS = 24 * 3600
BEAT_EVERY_SECONDS = 30
log = logging.getLogger("abteilo.worker")


class _Beat:
    """The heartbeat, written at the top of each round and again while a long pass makes progress (each document
    version), at most every BEAT_EVERY_SECONDS. A pass stuck inside one call still goes stale, as it should."""

    def __init__(self) -> None:
        self.last = float("-inf")

    def __call__(self, force: bool = False) -> None:
        if not force and time.monotonic() - self.last < BEAT_EVERY_SECONDS:
            return
        try:
            heartbeat("worker")   # the owner console and /metrics say when this loop has stopped
            self.last = time.monotonic()
        except Exception:
            log.exception('{"event":"heartbeat_failed"}')


def main() -> None:
    """Entry point of the background worker: runs indexing, graph projection, extraction and retention on a
    schedule."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    next_retention = next_models = 0.0
    beat = _Beat()
    while not stop.is_set():
        beat(force=True)
        try:
            run = index_all(on_progress=beat)
            if run.indexed or run.failed or run.retried:
                log.info('{"event":"index_run","indexed":%d,"failed":%d,"retried":%d}', run.indexed, run.failed, run.retried)
        except Exception:
            log.exception('{"event":"index_failed"}')
        try:
            graph = project_all()
            if graph.changes:
                log.info('{"event":"graph_projection","entities_changed":%d,"edges_added":%d,"edges_ended":%d}',
                         graph.entities_changed, graph.edges_added, graph.edges_ended)
            beat()
            extraction = extract_all(on_progress=beat)
            if extraction.done or extraction.failed:
                log.info('{"event":"graph_extraction","versions":%d,"failed":%d,"candidates":%d}',
                         extraction.done, extraction.failed, extraction.candidates)
        except Exception:
            log.exception('{"event":"graph_failed"}')
        if time.monotonic() >= next_retention:
            try:
                results = purge_all()
                log.info('{"event":"retention_run","companies":%d,"conversations_deleted":%d}',
                         len(results), sum(r.conversations_deleted for r in results))
            except Exception:
                log.exception('{"event":"retention_failed"}')
            next_retention = time.monotonic() + RETENTION_INTERVAL_SECONDS
        if time.monotonic() >= next_models:
            beat()
            try:
                refreshed = refresh_all()
                log.info('{"event":"model_refresh","stored":%d,"failed":%d}', refreshed.stored, refreshed.failed)
            except Exception:
                log.exception('{"event":"model_refresh_failed"}')
            next_models = time.monotonic() + MODEL_REFRESH_INTERVAL_SECONDS
        stop.wait(INDEX_INTERVAL_SECONDS)


if __name__ == "__main__":
    main()
