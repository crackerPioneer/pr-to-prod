"""Loopback-only HTTP tests with mocked GitHub data and assets."""

import contextlib
import http.client
import io
import json
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import watch


ARGS = SimpleNamespace(repository="example/demo", environment="production", limit=30, interval=300)
DATA = dict(version=1, repository=ARGS.repository, environment=ARGS.environment,
            generatedAt="2025-01-01T00:00:00Z", pullRequests=[], warnings=["Earlier warning."])


class WatchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = watch.Dashboard(0)
        cls.thread = threading.Thread(target=cls.server.serve_forever, args=(0.01,), daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.server.snapshot = watch.Snapshot()
        api = patch("watch.collect.collect", return_value=DATA)
        self.api = api.start()
        self.addCleanup(api.stop)

    def request(self, path="/snapshot.json", headers=(), method="GET"):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=2)
        try:
            conn.putrequest(method, path, skip_host=True)
            for name, value in headers or [("Host", self.server.authority)]:
                conn.putheader(name, value)
            conn.endheaders()
            response = conn.getresponse()
            self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            return response.status, response.read()
        finally:
            conn.close()

    def test_first_refresh_failure_then_recovery(self):
        self.api.side_effect = [RuntimeError("sensitive detail"), DATA]
        self.assertEqual(self.request(), (503, b'{"error": "First snapshot pending."}'))
        with contextlib.redirect_stderr(io.StringIO()):
            self.server.snapshot.refresh(ARGS)
        self.assertEqual(self.request(), (503, b'{"error": "Snapshot unavailable."}'))
        self.server.snapshot.refresh(ARGS)
        status, body = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), DATA)
        self.assertEqual(self.api.call_count, 2)

    def test_repeated_failures_keep_last_result_and_one_warning(self):
        self.api.side_effect = [DATA, ValueError(), ValueError(), DATA]
        self.server.snapshot.refresh(ARGS)
        with contextlib.redirect_stderr(io.StringIO()):
            for _ in range(2):
                self.server.snapshot.refresh(ARGS)
                status, body = self.request()
                self.assertEqual(status, 200)
                snapshot = json.loads(body)
                self.assertEqual(snapshot["generatedAt"], DATA["generatedAt"])
                self.assertEqual(len(snapshot["warnings"]), 2)
                self.assertIn("Refresh failed", snapshot["warnings"][-1])
        self.assertEqual(DATA["warnings"], ["Earlier warning."])
        self.server.snapshot.refresh(ARGS)
        self.assertEqual(json.loads(self.request()[1]), DATA)

    def test_host_origin_and_fetch_metadata(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        host = ("Host", self.server.authority)
        origin = "http://" + host[1]
        self.server.snapshot.refresh(ARGS)
        for headers in [
            [("Host", "localhost")], [("Host", host[1] + ".example")], [host, host],
            [("Accept", "*/*")], [host, ("Origin", "null")],
            [host, ("Origin", "http://localhost:8786")], [host, ("Origin", origin + ".example")],
            [host, ("Origin", origin), ("Origin", origin)], [host, ("Referer", origin + ".example/")],
            [host, ("Sec-Fetch-Site", "same-site")], [host, ("Sec-Fetch-Site", "cross-site")],
        ]:
            with self.subTest(headers=headers):
                self.assertEqual(self.request(headers=headers), (403, b""))
        valid = [host, ("Origin", origin), ("Referer", origin + "/"), ("Sec-Fetch-Site", "same-origin")]
        self.assertEqual(self.request(headers=valid)[0], 200)
        self.assertEqual(self.request(headers=[host, ("Sec-Fetch-Site", "none")])[0], 200)
        self.api.assert_called_once_with(ARGS.repository, ARGS.environment, ARGS.limit)

    @patch("watch.ROOT")
    def test_only_named_assets_and_in_memory_data(self, root):
        file = root.__truediv__.return_value
        file.is_symlink.return_value = False
        file.is_file.return_value = True
        file.read_bytes.return_value = b"demo"
        for path in ("/", "/index.html", "/style.css", "/app.js", "/model.js", "/stats.js"):
            self.assertEqual(self.request(path), (200, b"demo"))
            root.__truediv__.assert_called_with(path[1:] or "index.html")
        file.is_symlink.return_value = True
        self.assertEqual(self.request("/app.js"), (404, b""))
        root.reset_mock()
        for path in ("/collect.py", "/watch.py", "/../index.html", "/%2e%2e/index.html",
                     "//snapshot.json", "/snapshot.json?repository=another/repo", "/.git/config"):
            self.assertEqual(self.request(path), (404, b""))
        self.assertEqual(self.request()[0], 503)
        root.__truediv__.assert_not_called()
        self.api.assert_not_called()

    def test_watch_marker_only_on_served_page(self):
        self.assertNotIn(b"data-watch", (watch.ROOT / "index.html").read_bytes())
        for route in ["/", "/index.html"]:
            self.assertIn(b"<html data-watch ", self.request(route)[1])

    def test_no_mutating_routes_or_preflight(self):
        for method in ("POST", "DELETE", "OPTIONS", "PUT"):
            status, body = self.request(method=method)
            self.assertGreaterEqual(status, 400)
            self.assertEqual(body, b"")
        self.api.assert_not_called()

    def test_polling_uses_fixed_parameters(self):
        stopped = Mock()
        stopped.is_set.side_effect = [False, False, True]
        self.server.snapshot.poll(ARGS, stopped)
        stopped.wait.assert_called_with(300)
        self.assertEqual(self.api.call_count, 2)
        self.api.assert_called_with("example/demo", "production", 30)

    @patch("watch.Dashboard")
    def test_reject_invalid_options_before_listening(self, dashboard):
        for args in (["--port", "65536"], ["--interval", "0"], ["--limit", "101"],
                     ["--host", "0.0.0.0"], ["--output", "snapshot.json"]):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                watch.main(["example/demo", *args])
        dashboard.assert_not_called()


if __name__ == "__main__":
    unittest.main()
