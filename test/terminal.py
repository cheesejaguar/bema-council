"""Verify the actual CLI on sized POSIX PTYs. --screens verifies emulator viewports."""
import argparse
import errno
import os
from pathlib import Path
from review_fixture import make_fixture
import pty
import select
import shlex
import subprocess
import tempfile
import termios
import time

project = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--screens", action="store_true", help="also check visible cells with pyte")
args = parser.parse_args()
if args.screens:
    import pyte


class Session:
    def __init__(self, command, width, height):
        self.master, slave = pty.openpty()
        termios.tcsetwinsize(slave, (height, width))
        self.proc = subprocess.Popen(command, cwd=project, stdin=slave, stdout=slave, stderr=slave,
                                     env={"PATH": os.environ["PATH"], "TERM": "xterm-256color"})
        os.close(slave)
        self.data = bytearray()
        self.screen = pyte.Screen(width, height) if args.screens else None
        self.stream = pyte.ByteStream(self.screen) if self.screen else None

    def visible(self):
        return "\n".join(s.rstrip() for s in self.screen.display) if self.screen else self.data.decode(errors="replace")

    def read(self, until, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if until():
                return
            if not select.select([self.master], [], [], .1)[0]:
                continue
            try:
                chunk = os.read(self.master, 65536)
            except OSError as err:
                if err.errno == errno.EIO:
                    break
                raise
            if not chunk:
                break
            self.data.extend(chunk)
            if self.stream:
                self.stream.feed(chunk)
        assert until(), self.visible()

    def see(self, *parts):
        self.read(lambda: all(s in self.visible() for s in parts))

    def exit(self):
        self.read(lambda: b"Resume  node " in self.data or b"Replay  node " in self.data and self.proc.poll() is not None)
        assert self.proc.wait(timeout=3) == 0, self.visible()
        return self.data.split(b"\x1b[?1049l")[-1].decode()

    def close(self):
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait()
        os.close(self.master)


for width, height in [(80, 24), (36, 16)]:
    with tempfile.TemporaryDirectory(prefix="quorum-tty-") as root:
        p = Session(["node", "src/cli.ts", "demo", "--allow-fixture", "--step", "--root", root], width, height)
        try:
            p.see("Floor  open", "Enter  next round   q  pause")
            os.write(p.master, b"\r")
            p.see("Floor  Ada", "An empty list")
            p.see("Handoff  → Lin invited", "Enter  next round   q  pause")
            os.write(p.master, b"\r")
            p.see("Floor  Lin", "Objection  Lin → Ada", "Ada, I object")
            if args.screens:
                print(f"\n{width}×{height} · Lin speaking\n{p.visible()}")
            p.see("Handoff  → Ren invited", "Objection  Lin → Ada", "Enter  next round   q  pause")
            if args.screens:
                print(f"\n{width}×{height} · before pause\n{p.visible()}")
            os.write(p.master, b"q")
            summary = p.exit()
            assert "Paused by operator." in summary and "Handoff  → Ren invited" in summary
            command = shlex.split(next(line.removeprefix("Resume  ") for line in summary.splitlines() if line.startswith("Resume  ")))
            assert command[-1] == "--step" and command[2] == "resume"
        finally:
            p.close()
        resumed = Session(command, width, height)
        try:
            resumed.see("Floor  open", "Handoff  → Ren invited", "Enter  next round   q  pause")
            os.write(resumed.master, b"\r")
            resumed.see("Floor  Ren", "Lin, I would")
            resumed.see("Turn 3/6", "Floor  open", "Enter  next round   q  pause")
            os.write(resumed.master, b"\r")
            summary = resumed.exit()
            assert "All peers abstained." in summary and "Replay  node " in summary
            assert "Verdict  adopt · firstOr.length" in summary and "check #" in summary
        finally:
            resumed.close()
        print(f"PASS · {width}×{height} PTY · floor, objection, handoffs, pause and printed resume command")

    with tempfile.TemporaryDirectory(prefix="quorum-review-tty-") as folder:
        repo, patch = make_fixture(folder)
        cmd = ["node","src/cli.ts","review","--repo",str(repo),"--diff",str(patch),"--file","src/retry.ts",
               "--check","fallback-zero","--root",folder,"--step"]
        review = Session(cmd,width,height)
        try:
            review.see("offline diff review","Enter  next round   q  pause")
            os.write(review.master,b"\r")
            review.see("Handoff  → Lin invited","Enter  next round   q  pause")
            os.write(review.master,b"\r")
            review.see("Floor  Lin","Objection  Lin → Ada","src/retry.ts:2")
            if args.screens:
                print(f"\n{width}×{height} · scoped diff review\n{review.visible()}")
            review.see("Handoff  → Ren invited","Enter  next round   q  pause")
            os.write(review.master,b"\r")
            review.see("Floor  Ren","bundled check")
            review.see("Turn 3/6","Floor  open","Enter  next round   q  pause")
            os.write(review.master,b"\r")
            summary=review.exit()
            assert "Verdict  revise" in summary and "src/retry.ts:2" in summary and "before 0, after 9" in summary
        finally:
            review.close()
        print(f"PASS · {width}×{height} review PTY · file/line evidence, objection, scoped verdict")
