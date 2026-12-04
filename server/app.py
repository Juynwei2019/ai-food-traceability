"""Serve the native HTML interface and its Python JSON API."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import os
from pathlib import Path
import re
import sqlite3
from urllib.parse import parse_qs, urlsplit

from server.domain import Problem, ROLES, Store, require

ROOT = Path(__file__).resolve().parent.parent
MAX_BODY_SIZE = 200 * 1024


def reject_json_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")


class Handler(SimpleHTTPRequestHandler):
    server_version = "TraceLabPython/0.1"

    def __init__(self, *args, store, **kwargs):
        self.store = store
        super().__init__(*args, directory=str(ROOT / "public"), **kwargs)

    def do_GET(self):
        if self.is_api():
            self.handle_api()
        else:
            super().do_GET()

    def do_POST(self):
        if self.is_api():
            self.handle_api()
        else:
            self.send_json(404, {"error": "找不到此操作"})

    def is_api(self):
        path = urlsplit(self.path).path
        return path == "/api" or path.startswith("/api/")

    def send_json(self, status, data):
        payload = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def read_body(self):
        length = self.headers.get("Content-Length", "")
        require(re.fullmatch(r"[0-9]{1,10}", length), "請提供有效的操作資料")
        length = int(length)
        require(length <= MAX_BODY_SIZE, "操作資料過大", 413)
        try:
            body = json.loads(
                self.rfile.read(length), parse_constant=reject_json_constant
            )
        except (UnicodeDecodeError, ValueError) as error:
            raise Problem("資料格式不正確") from error
        require(isinstance(body, dict), "請提供有效的操作資料")
        return body

    def handle_api(self):
        try:
            status, result = self.dispatch()
            self.send_json(status, result)
        except Problem as error:
            self.send_json(error.status, {"error": str(error), **error.details})
        except sqlite3.IntegrityError:
            self.send_json(409, {"error": "資料衝突，請重新載入後再試"})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            logging.exception("API operation failed")
            self.send_json(500, {"error": "儲存失敗，請重新載入後再試"})

    def dispatch(self):
        url = urlsplit(self.path)
        path = url.path.rstrip("/")
        if self.command == "GET":
            if path == "/api/health":
                return 200, {"status": "ok"}
            if path == "/api/state":
                return 200, self.store.state()
            if match := re.fullmatch(r"/api/orders/([0-9]+)/history", path):
                return 200, self.store.history(match[1])
            if match := re.fullmatch(r"/api/lots/([0-9]+)/trace", path):
                direction = parse_qs(url.query, keep_blank_values=True).get(
                    "direction", ["backward"]
                )[0]
                return 200, self.store.trace(match[1], direction)
            raise Problem("找不到此操作", 404)

        role = self.headers.get("x-simulation-role")
        require(role in ROLES, "請先選擇作業角色")
        body = self.read_body()
        if path == "/api/boms":
            return 201, self.store.create_bom(body, role)
        if match := re.fullmatch(r"/api/boms/([0-9]+)/save", path):
            return 200, self.store.create_bom(body, role, match[1])
        if match := re.fullmatch(r"/api/boms/([0-9]+)/(submit|approve)", path):
            return 200, self.store.bom_action(match[1], match[2], role)
        if path == "/api/orders":
            return 201, self.store.open_order(body, role)
        if match := re.fullmatch(r"/api/orders/([0-9]+)/records", path):
            return 201, self.store.submit_record(match[1], body, role)
        if match := re.fullmatch(r"/api/records/([0-9]+)/(confirm|return)", path):
            return 200, self.store.record_action(match[1], match[2], body, role)
        raise Problem("找不到此操作", 404)

    def log_message(self, format_string, *args):
        logging.info(format_string, *args)


def create_server(store, host="127.0.0.1", port=0):
    return ThreadingHTTPServer((host, port), partial(Handler, store=store))


def main():
    parser = argparse.ArgumentParser(description="Food traceability HTML MVP")
    parser.add_argument(
        "--reload",
        action="store_true",
        help="Restart when Python or schema files change",
    )
    args = parser.parse_args()
    if args.reload:
        from server.dev import watch

        watch()
        return
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    store = Store(os.environ.get("DB_PATH", ROOT / "data" / "tracelab.sqlite"))
    server = create_server(store, "0.0.0.0", int(os.environ.get("PORT", "3000")))
    logging.info("TraceLab Python listening on %s", server.server_port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        store.close()


if __name__ == "__main__":
    main()
