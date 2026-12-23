"""Loopback-only dashboard. One notification per published snapshot, no browser polling."""

from __future__ import annotations

from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import secrets
import threading

from n2s_judge.evidence import check, packed
from .storage import atomic, _ordinary, writer

MARK = ".local-viewer.json"
PAGES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/comparison.html": "comparison.html",
    "/calibration.html": "calibration.html",
}


def _signal(home, tip, *, shutdown=False):
    marker = home / MARK
    if not marker.exists():
        return
    try:
        m = json.loads(marker.read_bytes())
        if not (
            isinstance(m["port"], int)
            and 1024 <= m["port"] <= 65535
            and re.fullmatch("[a-f0-9]{48}", m["token"])
        ):
            return
        c = HTTPConnection("127.0.0.1", m["port"], timeout=0.5)
        try:
            c.request(
                "POST",
                "/shutdown" if shutdown else "/published",
                body=tip,
                headers={"X-Local-Viewer": m["token"]},
            )
            response = c.getresponse()
            response.read(128)
            return response.status == 204
        finally:
            c.close()
    except (KeyError, TypeError, ValueError, HTTPException, OSError):
        pass


def publish(home, tip):
    """Notify a local viewer if present. Does not influence decisions."""
    _signal(home, tip)


def stop(home):
    check(_signal(home, "0" * 64, shutdown=True), "no local viewer acknowledged the stop request")
    return {"stopping": True}


class PageHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def allowed(self):
        return (
            self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"
            and self.headers.get("Sec-Fetch-Site", "none") in ("none", "same-origin")
            and self.client_address[0] == "127.0.0.1"
        )

    def respond(self, body=b"", status=200, kind="text/html; charset=utf-8"):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Type", kind)
        if body is not None:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_POST(self):
        srv = self.server
        if (
            not self.allowed()
            or self.path not in ("/published", "/shutdown")
            or self.headers.get("Content-Length") != "64"
            or not secrets.compare_digest(
                self.headers.get("X-Local-Viewer", "").encode(), srv.token.encode()
            )
        ):
            self.close_connection = True
            return self.respond(status=403)
        tip = self.rfile.read(64)
        if not re.fullmatch(rb"[a-f0-9]{64}", tip):
            return self.respond(status=400)
        if self.path == "/shutdown":
            self.respond(status=204)
            self.close_connection = True
            srv.shutdown()
            return
        with srv.changed:
            srv.latest = tip
            srv.changed.notify_all()
        self.respond(status=204)

    def do_GET(self):
        if not self.allowed():
            return self.respond(status=403)
        if self.path == "/events":
            return self.stream()
        name = PAGES.get(self.path)
        if name:
            p = self.server.home / name
            if p.is_file() and _ordinary(p):
                return self.respond(p.read_bytes())
        self.respond(status=404)

    def stream(self):
        srv = self.server
        if not srv.slots.acquire(blocking=False):
            return self.respond(status=503)
        self.close_connection = True
        try:
            self.respond(None, kind="text/event-stream")
            last = None
            while not srv.closing:
                with srv.changed:
                    srv.changed.wait_for(
                        lambda previous=last: srv.latest != previous or srv.closing, timeout=120
                    )
                    tip = srv.latest
                # Idle comment only discovers closed tabs. No requests for page content.
                data = b"data: " + tip if tip and tip != last else b": connected"
                self.wfile.write(data + b"\n\n")
                self.wfile.flush()
                last = tip
        except OSError:
            pass
        finally:
            srv.slots.release()


@contextmanager
def open_viewer(home, port):
    check(port == 0 or 1024 <= port <= 65535, "local port required")
    check((home / "index.html").is_file(), "run report first")
    with writer(home / "viewer"), ThreadingHTTPServer(("127.0.0.1", port), PageHandler) as server:
        server.home = home
        server.token = secrets.token_hex(24)
        server.changed = threading.Condition()
        server.latest = b""
        server.closing = False
        server.slots = threading.BoundedSemaphore(24)
        marker = home / MARK
        record = packed(dict(pid=os.getpid(), port=server.server_port, token=server.token))
        atomic(marker, record)
        try:
            yield server
        finally:
            with server.changed:
                server.closing = True
                server.changed.notify_all()
            if marker.is_file() and marker.read_bytes() == record:
                marker.unlink()


def serve(home, port):
    with open_viewer(home, port) as server:
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()
