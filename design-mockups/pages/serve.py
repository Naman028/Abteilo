"""Serve the mockups for local review, telling the browser never to keep old copies.

python serve.py [port]   (default 8767, bound to 127.0.0.1 only)
"""
import functools
import http.server
import pathlib
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8767
    handler = functools.partial(NoCache, directory=str(pathlib.Path(__file__).parent))
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"Serving mockups on http://127.0.0.1:{port}/ (no caching)")
        server.serve_forever()
