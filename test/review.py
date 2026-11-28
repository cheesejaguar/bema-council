"""Headless and containment tests for real, disposable Git repositories."""
import hashlib
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from review_fixture import BASE, HEAD, git, make_fixture

project = Path(__file__).resolve().parents[1]
cli = Path(os.environ.get("QUORUM_TEST_CLI", project/"src/cli.ts"))
def tree(path):
    result = {}
    for f in path.rglob("*"):
        s = f.lstat()
        content = os.readlink(f) if f.is_symlink() else hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else ""
        result[str(f.relative_to(path))] = (s.st_mode, s.st_mtime_ns, content)
    return result

class Review(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory(prefix="quorum-review-test-")
        self.addCleanup(d.cleanup)
        self.folder = Path(d.name)
        self.sessions = self.folder/"sessions"
        self.sessions.mkdir()
        self.repo, self.patch = make_fixture(self.folder)
        self.file = self.repo/"src/retry.ts"
    def call(self, *args, env=None):
        return subprocess.run(["node", str(cli), *args], cwd=self.repo,
            env={"PATH": os.environ["PATH"], "NO_COLOR":"1", **(env or {})}, capture_output=True, text=True, timeout=10)
    def review(self, *more, paths=("src/retry.ts",), env=None, root=None):
        files = [part for path in paths for part in ("--file", path)]
        return self.call("review", "--repo", str(self.repo), "--diff", str(self.patch), "--root", str(root or self.sessions), *files, *more, env=env)
    def test_real_diff_patch_replay_and_index(self):
        before=tree(self.repo)
        p=self.review("--check","fallback-zero","--patch")
        self.assertEqual(p.returncode,0,p.stderr)
        for s in ["offline diff review","Lin objection","src/retry.ts:2","before 0, after 9","Verdict  revise","Scope event #1"]:
            self.assertIn(s,p.stdout)
        session=next(self.sessions.iterdir())
        proposal=session/"proposal.patch"
        self.assertIn("+  return value ?? 9;",proposal.read_text())
        # Validate applicability on an independent copy. Leave both postimages intact.
        copy=self.folder/"patch-check";(copy/"src").mkdir(parents=True)
        (copy/"src/retry.ts").write_text(HEAD)
        git(copy,"apply","--check",str(proposal))
        self.assertEqual(tree(self.repo),before)
        self.file.rename(self.file.with_suffix(".away"))
        self.patch.unlink()
        replay=self.call("replay",str(session))
        self.assertEqual(replay.returncode,0,replay.stderr)
        self.assertIn("before 0, after 9",replay.stdout)
        journal=tree(session)
        self.assertEqual(self.call("resume",str(session)).returncode,0)
        self.assertEqual(tree(session),journal)
        moved=self.repo/'copied-session';session.rename(moved)
        moved_tree=tree(moved)
        self.assertNotEqual(self.call('resume',str(moved)).returncode,0)
        self.assertEqual(tree(moved),moved_tree)
    def test_git_helpers_and_project_entrypoints_never_invoked(self):
        # Every optional program is a benign marker writer. Configure only after creating the diff.
        marker=self.folder/"helper-ran"
        helper=self.folder/"marker.sh"
        helper.write_text('#!/bin/sh\nprintf ran >> "'+str(marker)+'"\n')
        helper.chmod(0o755)
        with (self.repo/".git/config").open("a") as f:
            f.write(f'\n[diff "example"]\n\tcommand = {helper}\n\ttextconv = {helper}\n[filter "example"]\n\tclean = {helper}\n\tsmudge = {helper}\n[core]\n\tfsmonitor = {helper}\n\tpager = {helper}\n\thooksPath = {self.folder}/hooks\n')
        (self.repo/".gitattributes").write_text("*.ts diff=example filter=example\n")
        hooks=self.folder/"hooks"; hooks.mkdir()
        (hooks/"post-index-change").symlink_to(helper)
        (self.repo/"tsconfig.json").write_text('{"compilerOptions":{"plugins":[{"name":"./local-plugin"}]}}')
        (self.repo/"local-plugin.js").write_text('throw Error("project plugin invoked")\n')
        before=tree(self.repo)
        p=self.review("--check","fallback-zero",env={"GIT_EXTERNAL_DIFF":str(helper),"GIT_PAGER":str(helper)})
        self.assertEqual(p.returncode,0,p.stderr)
        self.assertFalse(marker.exists());self.assertEqual(tree(self.repo),before)
        p=self.review();self.assertEqual(p.returncode,0,p.stderr)
        self.assertIn("no fixture check was selected",p.stdout)
        self.assertTrue(all(not (s/"proposal.patch").exists() for s in self.sessions.iterdir()))
    def test_scope_and_output_containment(self):
        for args in [(),("../retry.ts",),("/tmp/retry.ts",),(".git/example.ts",),("src//retry.ts",),("src/retry.ts","src/retry.ts"),("src/other.ts",)]:
            self.assertNotEqual(self.review(paths=args).returncode,0,args)
        before=tree(self.repo)
        for opts in [("--repo",str(self.repo)),("--live",),("--check","project-test"),("--root",str(self.repo)),("--root",str(self.repo/"src"))]:
            self.assertNotEqual(self.review(*opts).returncode,0,opts)
        for root in [self.repo,self.repo/"src"]:
            self.assertNotEqual(self.review(root=root).returncode,0)
        self.assertEqual(before,tree(self.repo))
        outside=self.folder/"regular.ts";self.file.rename(outside)
        self.file.symlink_to(outside)
        self.assertNotEqual(self.review().returncode,0)
        self.file.unlink();os.link(outside,self.file)
        self.assertNotEqual(self.review().returncode,0)
        self.file.unlink();self.file.write_text(HEAD)
        (self.repo/"src").rename(self.folder/"elsewhere")
        (self.repo/"src").symlink_to(self.folder/"elsewhere")
        self.assertNotEqual(self.review().returncode,0)
        self.assertEqual(list(self.sessions.iterdir()),[])
    def test_malformed_unsupported_and_stale_input(self):
        raw=self.patch.read_text()
        cases=[raw.replace("100644","120000"),raw.replace("100644","160000"),raw.replace("diff --git","diff --cc"),
               raw.replace("src/retry.ts","../retry.ts"),raw.replace("+1,3","+99,3"),raw.replace("-1,3","-1,1"),
               raw.replace("index ","index 0000000"),raw+"GIT binary patch\n",raw+raw,raw.replace("+++ b/","+++ a/"),
               raw.replace(" || 9;"," || 8;"),raw+"x"*100000]
        for text in cases:
            self.patch.write_text(text)
            p=self.review()
            self.assertNotEqual(p.returncode,0,text[:80])
        self.patch.write_text(raw)
        self.file.write_text(HEAD+"// divergent snapshot\n")
        self.assertNotEqual(self.review().returncode,0)
        self.assertEqual(list(self.sessions.iterdir()),[])
    def test_parser_ignores_project_initialization_strings_and_non_numeric_parameters(self):
        folder=self.folder/"inert";folder.mkdir()
        base="throw Error('project initializer ran');\nconst note='return value ?? 9;';\n"+BASE.replace("number | undefined","string | undefined")
        self.repo,self.patch=make_fixture(folder,base=base,head=base.replace("??","||"))
        p=self.review("--check","fallback-zero","--patch")
        self.assertEqual(p.returncode,0,p.stderr)
        self.assertIn("Verdict  undecided",p.stdout)
        self.assertIn("No supported correction",p.stdout)
    def test_multi_file_scope_and_abstention(self):
        alt=self.folder/"other";alt.mkdir()
        self.repo,self.patch=make_fixture(alt,base='export const value = 1;\n',head='export const value = 2;\n',extra=True)
        self.assertNotEqual(self.review().returncode,0)
        p=self.review("--check","fallback-zero","--patch",paths=("src/label.ts","src/retry.ts"))
        self.assertEqual(p.returncode,0,p.stderr)
        for s in ["src/label.ts","src/retry.ts","Verdict  undecided","No supported correction"]:
            self.assertIn(s,p.stdout)
        self.assertFalse(any((s/"proposal.patch").exists() for s in self.sessions.iterdir()))

if __name__ == "__main__":
    unittest.main(verbosity=2)
