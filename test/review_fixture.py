"""Create a disposable Git diff for Quorum without using personal Git settings."""
import os
import subprocess
import sys
import shlex
import tempfile
from pathlib import Path

BASE = "export function retries(value: number | undefined) {\n  return value ?? 9;\n}\n"
HEAD = BASE.replace("??", "||")

def git(repo, *args):
    return subprocess.check_output(["git", "--no-pager", "--no-optional-locks", "-c",
        "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", *args], cwd=repo,
        env={"PATH": "/usr/bin:/bin", "HOME": str(repo.parent), "GIT_CONFIG_NOSYSTEM": "1",
             "GIT_CONFIG_GLOBAL": "/dev/null", "LC_ALL": "C"})

def make_fixture(folder, base=BASE, head=HEAD, extra=False):
    folder = Path(folder)
    repo = folder / "checkout"
    repo.mkdir()
    (repo / "src").mkdir()
    git(repo, "init", "--quiet", "--template=")
    source = repo / "src/retry.ts"
    source.write_text(base)
    paths = ["src/retry.ts"]
    if extra:
        (repo/"src/label.ts").write_text("export const label = 'old';\n")
        paths.append("src/label.ts")
    git(repo, "add", "--", *paths)
    source.write_text(head)
    if extra:
        (repo/"src/label.ts").write_text("export const label = 'new';\n")
    patch = folder / "change.diff"
    patch.write_bytes(git(repo, "diff", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", "--", *paths))
    return repo, patch

if __name__ == "__main__":
    folder = Path(tempfile.mkdtemp(prefix="quorum-review-"))
    repo, patch = make_fixture(folder)
    print(folder if sys.argv[1:] == ['--path'] else shlex.join(['--repo',str(repo),'--diff',str(patch),'--file','src/retry.ts']))
