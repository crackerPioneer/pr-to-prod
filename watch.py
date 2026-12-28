#!/usr/bin/env python3
"""Refresh GitHub data in memory and serve this dashboard on 127.0.0.1."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading

import collect


ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/app.js": ("app.js", "text/javascript"),
    "/stats.js": ("stats.js", "text/javascript"),
    "/model.js": ("model.js", "text/javascript"),
}


class Snapshot:
    """One foreground process, one polling thread. HTTP readers never run gh."""

    def __init__(self):
        self.lock = threading.Lock()
        self.data = None
        self.failed = False

    def refresh(self, args):
        try:
            fresh = collect.collect(args.repository, args.environment, args.limit)
        except Exception:
            with self.lock:
                self.failed = True
            print("Refresh failed. Check GitHub CLI authentication and access.", file=sys.stderr)
            return
        with self.lock:
            self.data = fresh
            self.failed = False

    def read(self):
        with self.lock:
            if self.data is None:
                message = "Snapshot unavailable." if self.failed else "First snapshot pending."
                return 503, {"error": message}
            if self.failed:
                warnings = self.data["warnings"] + ["Refresh failed. Showing the previous snapshot."]
                return 200, dict(self.data, warnings=warnings)
            return 200, self.data

    def poll(self, args, stopped):
        while not stopped.is_set():
            self.refresh(args)
            stopped.wait(args.interval)


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def reply(self, code, body=b"", mime="text/plain"):
        self.send_response_only(code)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                         "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def send_error(self, code, message=None, explain=None):
        self.reply(code)

    def local_request(self):
        host = self.server.authority
        origin = "http://" + host
        referrers = self.headers.get_all("Referer", [])
        return (self.headers.get_all("Host") == [host]
                and self.headers.get_all("Origin") in (None, [origin])
                and self.headers.get_all("Sec-Fetch-Site") in (None, ["same-origin"], ["none"])
                and (not referrers or (len(referrers) == 1 and referrers[0].startswith(origin + "/"))))

    def do_GET(self):
        if not self.local_request():
            return self.reply(403)
        # Reject rewritten request targets (including double slashes) and query strings.
        if self.requestline.split()[1] != self.path:
            return self.reply(404)
        if self.path == "/snapshot.json":
            code, data = self.server.snapshot.read()
            return self.reply(code, json.dumps(data).encode("utf-8"), "application/json")
        if self.path not in ASSETS:
            return self.reply(404)
        name, mime = ASSETS[self.path]
        path = ROOT / name
        try:
            if path.is_symlink() or not path.is_file():
                return self.reply(404)
            content = path.read_bytes()
            if name == "index.html":
                content = content.replace(b"<html ", b"<html data-watch ", 1)
        except OSError:
            return self.reply(404)
        self.reply(200, content, mime)


class Dashboard(ThreadingHTTPServer):
    def __init__(self, port):
        super().__init__(("127.0.0.1", port), Handler)
        self.authority = "127.0.0.1" if self.server_port == 80 else f"127.0.0.1:{self.server_port}"
        self.snapshot = Snapshot()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interval", type=int, default=300, help="seconds between refreshes")
    parser.add_argument("--port", type=int, default=8786)
    args = collect.parse_source_args(parser, argv)
    if not 1 <= args.port <= 65535 or not 1 <= args.interval <= threading.TIMEOUT_MAX:
        parser.error("use a port between 1 and 65535 and a positive interval in seconds")
    try:
        server = Dashboard(args.port)
    except OSError:
        parser.error(f"cannot listen on 127.0.0.1:{args.port}")
    with server:
        stopped = threading.Event()
        poller = threading.Thread(target=server.snapshot.poll, args=(args, stopped), daemon=True)
        poller.start()
        print(f"Open http://{server.authority}/   Press Ctrl+C to stop.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stopped.set()


if __name__ == "__main__":
    main()
