"""A viewer must be local, read-only for browsers and driven by publications."""

from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest

from n2s_rsi import viewer


class Viewer(unittest.TestCase):
    def test_restricted_stream_and_shutdown(self):
        with TemporaryDirectory() as t:
            home = Path(t)
            (home / "index.html").write_bytes(b"test")
            (home / "journal.sqlite3").write_bytes(b"private")
            with viewer.open_viewer(home, 0) as http:
                process = threading.Thread(
                    target=http.serve_forever, kwargs=dict(poll_interval=0.05), daemon=True
                )
                process.start()

                def connect():
                    return HTTPConnection("127.0.0.1", http.server_port, timeout=3)

                stream = connect()
                browser = connect()
                try:
                    for path, code in [
                        ("/", 200),
                        ("/journal.sqlite3", 404),
                        ("/" + viewer.MARK, 404),
                        ("/../index.html", 404),
                        ("/%2e%2e/index.html", 404),
                    ]:
                        browser.request("GET", path)
                        response = browser.getresponse()
                        self.assertEqual(response.status, code)
                        self.assertNotIn(b"private", response.read())
                    browser.request("GET", "/", headers={"Host": "thirdparty.example"})
                    self.assertEqual(browser.getresponse().status, 403)
                    browser.close()
                    browser.request("POST", "/shutdown", body="b" * 64)
                    self.assertEqual(browser.getresponse().status, 403)
                    stream.request("GET", "/events")
                    s = stream.getresponse()
                    self.assertEqual(s.getheader("content-type"), "text/event-stream")
                    self.assertEqual(s.readline().strip(), b": connected")
                    s.readline()
                    viewer.publish(home, "a" * 64)
                    self.assertEqual(s.readline().strip(), b"data: " + b"a" * 64)
                    self.assertRaises(ValueError, viewer.open_viewer(home, 0).__enter__)
                    self.assertTrue(viewer.stop(home)["stopping"])
                    process.join(3)
                    self.assertFalse(process.is_alive())
                finally:
                    stream.close()
                    browser.close()
                    http.shutdown()
                    process.join(3)
            self.assertFalse((home / viewer.MARK).exists())
