"""Own a macOS serial port for one RSAT terminal and its modem transfers."""
import base64
import errno
import fcntl
import json
import os
from pathlib import Path
import re
import resource
import select
import selectors
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import termios
import time

BAUDS = (9600, 19200, 38400, 57600, 115200)
PROGRAMS = {
    "xmodem": ("lsx", "lrx", []),
    "xmodem-1k": ("lsx", "lrx", ["-k"]),
    "ymodem": ("lsb", "lrb", []),
    "zmodem": ("lsz", "lrz", []),
}
MAX_FILE = 64 * 1024 * 1024
MAX_TIME = 7200
MAX_INPUT = 65536
POLL_INTERVAL = 0.015


def emit(kind, **fields):
    print(json.dumps(dict(type=kind, **fields), ensure_ascii=True), flush=True)


def configure(fd, baud, bits, parity, stops, flow):
    original = termios.tcgetattr(fd)
    settings = original.copy()
    settings[6] = original[6].copy()
    settings[0] = (termios.IXON | termios.IXOFF) if flow == "software" else 0
    if parity != "none":
        settings[0] |= termios.INPCK
    settings[1] = settings[3] = 0
    settings[2] = termios.CLOCAL | termios.CREAD | {7: termios.CS7, 8: termios.CS8}[bits]
    if parity != "none":
        settings[2] |= termios.PARENB | (termios.PARODD if parity == "odd" else 0)
    if stops == 2:
        settings[2] |= termios.CSTOPB
    if flow == "hardware":
        settings[2] |= getattr(termios, "CRTSCTS", 0x30000)
    settings[4] = settings[5] = getattr(termios, "B" + str(baud))
    settings[6][termios.VMIN], settings[6][termios.VTIME] = 1, 0
    termios.tcsetattr(fd, termios.TCSANOW, settings)
    return original


def file_limit():
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_FILE, MAX_FILE))


class Transfer:
    def __init__(self, command, baud, parity, stops):
        self.direction = command["direction"]
        self.destination = Path(command["path"])
        self.temp = None
        self.progress = b""
        self.started = time.monotonic()
        self.to_wire = bytearray()
        self.to_peer = bytearray()
        self.peer_open = True
        bits_per_byte = 1 + 8 + stops + int(parity != "none")
        self.bytes_per_second = baud / bits_per_byte
        self.write_size = max(1, int(self.bytes_per_second * POLL_INTERVAL))
        self.next_write = self.started
        sender, receiver, options = PROGRAMS[command["protocol"]]
        sending = self.direction == "send"
        executable = shutil.which(sender if sending else receiver, path="/opt/homebrew/bin:/usr/local/bin")
        if not executable:
            raise ValueError("Install lrzsz with Homebrew to enable file transfer.")
        if sending:
            info = self.destination.stat()
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= min(MAX_FILE, baud // 10 * 5400):
                raise ValueError("Select a nonempty regular file within the size limit for this speed.")
            args = [executable, "-vv", *options, "--", str(self.destination)]
            cwd = None
        else:
            self.temp = tempfile.TemporaryDirectory(prefix=".rsat-serial-", dir=self.destination.parent)
            cwd = self.temp.name
            args = [executable, "-vv", "-b", "-R"]
            if receiver == "lrx":
                args += ["received.bin"]
        self.peer, child_socket = socket.socketpair()
        self.peer.setblocking(False)
        try:
            with child_socket:
                self.child = subprocess.Popen(args, cwd=cwd, stdin=child_socket, stdout=child_socket,
                                              stderr=subprocess.PIPE, preexec_fn=file_limit)
            os.set_blocking(self.child.stderr.fileno(), False)
        except BaseException:
            self.peer.close()
            if self.temp:
                self.temp.cleanup()
            raise

    def relay(self, fd):
        reads = []
        writes = [fd] if self.to_wire and time.monotonic() >= self.next_write else []
        if self.peer_open:
            if len(self.to_peer) < MAX_INPUT:
                reads.append(fd)
            if len(self.to_wire) < MAX_INPUT:
                reads.append(self.peer)
            if self.to_peer:
                writes.append(self.peer)
        readable, writable, _ = select.select(reads, writes, [], 0)
        if fd in readable:
            data = os.read(fd, 8192)
            if not data:
                raise OSError(errno.ENODEV, "Serial port disconnected")
            self.to_peer.extend(data)
        if self.peer in readable:
            data = self.peer.recv(8192)
            if data:
                self.to_wire.extend(data)
            else:
                self.peer_open = False
        if fd in writable:
            # USB console adapters can deliver bursts faster than the
            # switch UART can consume even when a baud rate is configured.
            count = os.write(fd, self.to_wire[:self.write_size])
            del self.to_wire[:count]
            self.next_write = time.monotonic() + count / self.bytes_per_second
        if self.peer in writable and self.peer_open:
            try:
                del self.to_peer[:self.peer.send(self.to_peer)]
            except BrokenPipeError:
                self.peer_open = False

    def update(self, fd):
        self.relay(fd)
        try:
            self.progress += os.read(self.child.stderr.fileno(), 4096)
        except BlockingIOError:
            pass
        *lines, self.progress = re.split(rb"[\r\n]", self.progress)
        self.progress = self.progress[-4096:]
        for line in reversed(lines):
            match = re.search(rb"Bytes\s+(?:Sent|received):\s*(\d+)", line, re.IGNORECASE)
            if match:
                emit("progress", bytes=int(match[1]))
                break
        result = self.child.poll()
        return result if not self.peer_open and not self.to_wire else None

    def close(self, fd, done=False, cancel=False):
        try:
            if self.child.poll() is None:
                self.child.terminate()
                try:
                    self.child.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    self.child.kill()
                    self.child.wait()
            if cancel:
                try:
                    os.write(fd, b"\x18" * 8)
                except OSError:
                    pass
            if done and self.temp:
                entries = list(Path(self.temp.name).iterdir())
                if len(entries) != 1 or entries[0].is_symlink() or not entries[0].is_file():
                    raise ValueError("The receiver must return exactly one regular file.")
                os.replace(entries[0], self.destination)
        finally:
            self.peer.close()
            self.child.stderr.close()
            if self.temp:
                self.temp.cleanup()


def console(port, baud, bits, parity, stops, flow):
    flags = os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK | os.O_NOFOLLOW
    fd = os.open(port, flags)
    original = transfer = None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.ioctl(fd, termios.TIOCEXCL)
        original = configure(fd, baud, bits, parity, stops, flow)
        with selectors.SelectSelector() as selectorset:
            stdin = sys.stdin.fileno()
            selectorset.register(stdin, selectors.EVENT_READ)
            selectorset.register(fd, selectors.EVENT_READ)
            messages = b""
            outgoing = bytearray()
            emit("connected")
            while True:
                for key, mask in selectorset.select(POLL_INTERVAL if transfer else 0.5):
                    if key.fd == fd:
                        if transfer:
                            continue
                        if mask & selectors.EVENT_READ:
                            incoming = os.read(fd, 8192)
                            if not incoming:
                                raise OSError(errno.ENODEV, "Serial port disconnected")
                            emit("output", data=base64.b64encode(incoming).decode("ascii"))
                        if mask & selectors.EVENT_WRITE and outgoing:
                            del outgoing[:os.write(fd, outgoing)]
                        selectorset.modify(fd, selectors.EVENT_READ | (selectors.EVENT_WRITE if outgoing else 0))
                        continue
                    chunk = os.read(stdin, 32768)
                    if not chunk:
                        return
                    *lines, messages = (messages + chunk).split(b"\n")
                    for line in lines:
                        command = json.loads(line)
                        action = command["action"]
                        if action == "close":
                            return
                        if action == "cancel" and transfer:
                            transfer.close(fd, cancel=True)
                            transfer = None
                            selectorset.register(fd, selectors.EVENT_READ)
                            emit("cancelled")
                        if action == "input" and not transfer:
                            data = base64.b64decode(command["data"], validate=True)
                            if len(outgoing) + len(data) > MAX_INPUT:
                                emit("error", message="Serial input queue is full. Paste smaller blocks.")
                                continue
                            outgoing.extend(data)
                            selectorset.modify(fd, selectors.EVENT_READ | selectors.EVENT_WRITE)
                        if action == "transfer" and not transfer:
                            if bits != 8 or flow == "software":
                                emit("error", message="Binary transfer requires 8 data bits and no software flow control.")
                                continue
                            if outgoing:
                                emit("error", message="Wait for pending console input before starting a transfer.")
                                continue
                            try:
                                transfer = Transfer(command, baud, parity, stops)
                                selectorset.unregister(fd)
                                emit("transferring")
                            except (OSError, ValueError) as error:
                                emit("error", message=str(error))
                if transfer:
                    result = transfer.update(fd)
                    expired = time.monotonic() - transfer.started > MAX_TIME
                    if result is not None or expired:
                        done = result == 0 and not expired
                        try:
                            transfer.close(fd, done=done, cancel=expired)
                            if done:
                                emit("complete")
                            else:
                                emit("error", message="Transfer timed out." if expired else "Transfer failed. Check protocol and receiver readiness.")
                        except (OSError, ValueError) as error:
                            emit("error", message=str(error))
                        transfer = None
                        selectorset.register(fd, selectors.EVENT_READ)
    finally:
        try:
            if transfer:
                transfer.close(fd, cancel=True)
            if original:
                termios.tcsetattr(fd, termios.TCSANOW, original)
        except OSError:
            pass
        finally:
            os.close(fd)


def interrupted(*_):
    raise SystemExit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    try:
        _, port, baud, bits, parity, stops, flow = sys.argv
        console(port, int(baud), int(bits), parity, int(stops), flow)
    except OSError as error:
        message = "Serial port is busy. Close the other terminal and try again." if error.errno in (errno.EBUSY, errno.EAGAIN) else str(error)
        emit("disconnected", message=message)
        sys.exit(1)
