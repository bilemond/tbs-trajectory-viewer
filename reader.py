"""Optional localhost reader for the full OSS call behind a selected step."""

import argparse
import http.client
import json
import os
import threading
import urllib.error
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import capture
from snapshot import DATA, ID, ROOT, read_catalog

catalog = read_catalog()
runs = {
    r["aid"]
    for task in catalog["tasks"]
    for r in task["runs"]
    if ID.fullmatch(r["aid"])
}
assets = {
    "/": ROOT / "index.html",
    "/index.html": ROOT / "index.html",
    "/style.css": ROOT / "style.css",
    "/app.js": ROOT / "app.js",
    "/data/catalog.js": DATA / "catalog.js",
}
assets.update(
    {"/data/runs/" + aid + ".js": DATA / "runs" / (aid + ".js") for aid in runs}
)
throttle = threading.BoundedSemaphore(2)


class Reader(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    @property
    def host(self):
        return f"127.0.0.1:{self.server.server_port}"

    def reply(self, content=b"", kind="text/plain", status=200):
        try:
            self.send_response(status)
            for key, value in [
                ("Content-Type", kind + "; charset=utf-8"),
                ("Content-Length", str(len(content))),
                ("Referrer-Policy", "no-referrer"),
                ("Cross-Origin-Resource-Policy", "same-origin"),
                ("X-Content-Type-Options", "nosniff"),
                ("X-Frame-Options", "DENY"),
                ("Cache-Control", "no-store"),
                (
                    "Content-Security-Policy",
                    "default-src 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'",
                ),
            ]:
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(content)
        except ConnectionError:
            pass

    def respond_json(self, obj):
        self.reply(
            json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode(),
            "application/json",
        )

    def allowed(self):
        return self.headers.get("Host") == self.host and self.headers.get(
            "Sec-Fetch-Site", "none"
        ) in ("same-origin", "none")

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        landing = (
            path in ("/", "/index.html")
            and self.headers.get("Host") == self.host
            and self.headers.get("Sec-Fetch-Mode") == "navigate"
            and self.headers.get("Sec-Fetch-Dest") == "document"
        )
        if not (landing or self.allowed()):
            return self.reply(status=403)
        if path == "/api/status":
            return self.respond_json(
                {"version": catalog["version"], "oss": capture.available()}
            )
        if path == "/favicon.ico":
            return self.reply(status=204)
        target = assets.get(path)
        if not target or not target.is_file():
            return self.reply(status=404)
        self.reply(
            target.read_bytes(),
            {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}[
                target.suffix
            ],
        )

    def do_POST(self):
        if (
            not self.allowed()
            or self.headers.get("Origin") != "http://" + self.host
            or self.headers.get("X-TBS-Read") != "1"
            or self.path != "/api/step"
        ):
            return self.reply(status=403)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n < 512:
                raise ValueError
            req = json.loads(self.rfile.read(n))
            aid, ordno, mode = req["aid"], req["ordinal"], req["mode"]
            if (
                aid not in runs
                or type(ordno) is not int
                or mode not in ("turn", "input", "output")
                or ordno not in capture.source(aid)[1]
            ):
                raise ValueError
        except (KeyError, TypeError, ValueError):
            return self.reply(status=400)
        try:
            with throttle:
                self.respond_json(capture.lookup(aid, ordno, mode))
        except capture.CredentialsMissing:
            return self.reply(status=424)
        except urllib.error.HTTPError as e:
            return self.reply(status=e.code if e.code in (403, 404) else 502)
        except (TimeoutError, ConnectionError):
            return self.reply(status=504)
        except (
            OSError,
            http.client.HTTPException,
            ValueError,
            LookupError,
            TypeError,
        ) as e:
            print("Read failed", type(e).__name__, flush=True)
            return self.reply(status=502)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--port",
        type=int,
        default=18470,
        help="Local port. Use 0 for automatic selection.",
    )
    parser.add_argument(
        "--open",
        action="store_true",
        help="Open the local page in the default browser.",
    )
    args = parser.parse_args()
    os.umask(0o077)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), Reader)
    except OSError:
        if args.port != 18470:
            raise
        server = ThreadingHTTPServer(("127.0.0.1", 0), Reader)
    url = f"http://127.0.0.1:{server.server_port}/"
    print("TBS  " + url + "   ·   Ctrl+C to stop", flush=True)
    if args.open:
        threading.Timer(0.25, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
