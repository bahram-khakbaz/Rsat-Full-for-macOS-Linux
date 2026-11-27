"""Exercise the serial helper with real lrzsz peers on a pseudo-terminal."""
import base64
import json
import os
from pathlib import Path
import pty
import select
import socket
import subprocess
import sys
import tempfile
import time
import unittest

HELPER = Path(__file__).resolve().parents[1] / "serial-console.py"
BIN = next((path for path in (Path("/opt/homebrew/bin"), Path("/usr/local/bin")) if (path / "lsx").is_file()), None)
PEERS = {
    "xmodem": ("lsx", "lrx", []),
    "xmodem-1k": ("lsx", "lrx", ["-k"]),
    "ymodem": ("lsb", "lrb", []),
    "zmodem": ("lsz", "lrz", []),
}


@unittest.skipUnless(sys.platform == "darwin" and BIN, "macOS and lrzsz required")
class SerialConsoleTest(unittest.TestCase):
    def setUp(self):
        self.master, slave = pty.openpty()
        self.addCleanup(os.close, self.master)
        self.port = os.ttyname(slave)
        self.helper = subprocess.Popen(
            [sys.executable, "-u", str(HELPER), self.port, "115200", "8", "none", "1", "none"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0,
        )
        self.addCleanup(self.stop_helper)
        os.close(slave)
        self.events = b""
        self.wait_for("connected")

    def stop_helper(self):
        self.helper.stdin.close()
        try:
            self.helper.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.helper.kill()
            self.helper.wait()
        self.helper.stdout.close()

    def wait_for(self, kind):
        end = time.monotonic() + 12
        while time.monotonic() < end:
            if b"\n" in self.events:
                event, self.events = self.events.split(b"\n", 1)
                data = json.loads(event)
                if data["type"] == kind:
                    return data
                self.assertNotIn(data["type"], {"disconnected", "error"}, data)
                continue
            ready, _, _ = select.select([self.helper.stdout], [], [], max(0, end - time.monotonic()))
            if ready:
                block = os.read(self.helper.stdout.fileno(), 8192)
                self.assertTrue(block, "serial helper exited")
                self.events += block
        self.fail(f"serial event {kind} did not arrive")

    def send(self, action, **fields):
        self.helper.stdin.write(json.dumps(dict(action=action, **fields)).encode() + b"\n")

    def run_peer(self, args, directory):
        wire, modem = socket.socketpair()
        with wire, modem, subprocess.Popen(args, cwd=directory, stdin=modem, stdout=modem,
                                            stderr=subprocess.PIPE) as process:
            modem.close()
            deadline = time.monotonic() + 15
            try:
                while time.monotonic() < deadline:
                    readable, _, _ = select.select([wire, self.master], [], [], 0.2)
                    if wire in readable:
                        data = wire.recv(4096)
                        if not data:
                            break
                        os.write(self.master, data)
                    if self.master in readable:
                        wire.sendall(os.read(self.master, 4096))
                _, errors = process.communicate(timeout=3)
            except (subprocess.TimeoutExpired, BrokenPipeError):
                if process.poll() is None:
                    process.kill()
                _, errors = process.communicate()
                self.fail(f"transfer did not complete: {errors!r}")
            self.assertEqual(process.returncode, 0, errors)

    def test_ansi_input_cancel_and_bidirectional_transfers(self):
        sample = b"\x1b[32mSwitch#\x1b[0m"
        os.write(self.master, sample)
        self.assertEqual(base64.b64decode(self.wait_for("output")["data"]), sample)
        self.send("input", data=base64.b64encode(b"\r").decode())
        self.assertTrue(select.select([self.master], [], [], 4)[0])
        self.assertEqual(os.read(self.master, 1024), b"\r")
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source = base / "test.bin"
            contents = bytes(range(256)) * 4
            source.write_bytes(contents)
            for protocol, (sender, receiver, options) in PEERS.items():
                with self.subTest(protocol=protocol):
                    peer_dir = base / protocol
                    peer_dir.mkdir()
                    self.send("transfer", direction="send", protocol=protocol, path=str(source))
                    self.wait_for("transferring")
                    name = "rx.bin" if receiver == "lrx" else source.name
                    self.run_peer([str(BIN / receiver), "-b", "-R"] + ([name] if receiver == "lrx" else []), peer_dir)
                    self.wait_for("complete")
                    self.assertEqual((peer_dir / name).read_bytes(), contents)
                    target = peer_dir / "from-peer.bin"
                    self.send("transfer", direction="receive", protocol=protocol, path=str(target))
                    self.wait_for("transferring")
                    self.run_peer([str(BIN / sender), *options, str(source)], peer_dir)
                    self.wait_for("complete")
                    self.assertEqual(target.read_bytes(), contents)
            retained = base / "keep.bin"
            retained.write_bytes(b"keep me")
            self.send("transfer", direction="receive", protocol="xmodem", path=str(retained))
            self.wait_for("transferring")
            self.send("cancel")
            self.wait_for("cancelled")
            self.assertEqual(retained.read_bytes(), b"keep me")
            self.assertEqual(list(base.glob(".rsat-serial-*")), [])


if __name__ == "__main__":
    unittest.main()
