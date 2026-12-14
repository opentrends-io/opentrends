#!/usr/bin/env python3
"""Forwards OpenTrends' embedding requests to SiliconFlow from this machine.

From 2026-12-09 SiliconFlow refused most requests from Cloudflare Workers
("RPM limit exceeded") while the same key worked from other networks. The API
Worker calls SiliconFlow directly first and, once refused, sends its requests
here instead (apps/server/src/trends/services/event-embedding.ts).

It forwards one thing: POST /v1/embeddings to SiliconFlow, with the caller's
Authorization header passed on. It keeps no key; a request without the right
X-Relay-Token is refused, so it is no open proxy. Standard library only.

    RELAY_TOKEN=... python3 relay.py            # listens on 127.0.0.1:8787

Environment: RELAY_TOKEN (required, 16+ characters), RELAY_HOST (default
127.0.0.1), RELAY_PORT (default 8787).
"""

import hmac
import json
import os
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UPSTREAM = "https://api.siliconflow.cn/v1/embeddings"
PATH = "/v1/embeddings"
MAX_BODY_BYTES = 512 * 1024
UPSTREAM_TIMEOUT_SECONDS = 60
# Response headers worth passing back: what the Worker reads or logs.
PASSED_HEADERS = ("content-type", "retry-after", "x-siliconcloud-trace-id")

TOKEN = os.environ.get("RELAY_TOKEN", "")


class Relay(BaseHTTPRequestHandler):
    server_version = "opentrends-relay"
    sys_version = ""

    def _reply(self, status, body, headers=()):
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _error(self, status, message):
        body = json.dumps({"data": None, "message": message}).encode()
        self._reply(status, body, [("Content-Type", "application/json")])

    def do_GET(self):
        if self.path == "/healthz":
            self._reply(200, b"ok", [("Content-Type", "text/plain")])
        else:
            self._error(404, "not found")

    def do_POST(self):
        if self.path != PATH:
            self._error(404, "not found")
            return
        given = self.headers.get("X-Relay-Token", "")
        if not hmac.compare_digest(given.encode(), TOKEN.encode()):
            self._error(403, "relay token missing or wrong")
            return
        authorization = self.headers.get("Authorization", "")
        if not authorization.startswith("Bearer "):
            self._error(401, "missing Authorization")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if length <= 0 or length > MAX_BODY_BYTES:
            self._error(413, "body missing or too large")
            return
        body = self.rfile.read(length)
        request = urllib.request.Request(
            UPSTREAM,
            data=body,
            headers={
                "Authorization": authorization,
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(
                request, timeout=UPSTREAM_TIMEOUT_SECONDS
            ) as response:
                self._pass_on(response.status, response.headers, response.read())
        except urllib.error.HTTPError as error:
            self._pass_on(error.code, error.headers, error.read())
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            self._error(502, f"upstream unreachable: {error}")

    def _pass_on(self, status, headers, body):
        passed = [
            (name, headers[name]) for name in PASSED_HEADERS if headers.get(name)
        ]
        self._reply(status, body, passed)

    def log_message(self, format, *args):
        # One line per request, without headers or bodies (they carry the key
        # and the texts).
        sys.stderr.write(
            "%s %s\n" % (self.log_date_time_string(), format % args)
        )


def main():
    if len(TOKEN) < 16:
        sys.exit("RELAY_TOKEN must be set to at least 16 characters")
    host = os.environ.get("RELAY_HOST", "127.0.0.1")
    port = int(os.environ.get("RELAY_PORT", "8787"))
    server = ThreadingHTTPServer((host, port), Relay)
    sys.stderr.write(f"relay listening on {host}:{port}\n")
    server.serve_forever()


if __name__ == "__main__":
    main()
