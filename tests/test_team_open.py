"""Exercise the native launcher's project-open contract in a disposable home."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ENTRY = Path(__file__).resolve().parents[1] / "src" / "fs_team_preview.py"


class ProjectOpenTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.root = self.home / "测试 project"
        self.root.mkdir()
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.home),
                        RELAYCOMB_CONFIG_DIR=str(self.home / "config"))

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, env=self.env).strip()

    def launch(self, mode=None, root=None):
        root = root or self.root
        mode = mode or "--open:" + str(root.stat().st_ino)
        return subprocess.check_output(
            [sys.executable, "-ISB", str(ENTRY), str(root), mode],
            cwd=self.home, env=self.env, input=b"", timeout=20,
        ).decode().strip().split("#")[0]

    def test_selected_then_restored(self):
        secret = self.root / ".env"
        secret.write_text("private")
        self.assertTrue(self.launch().startswith("http://127.0.0.1:"))
        self.assertEqual(self.git("ls-tree", "-r", "--name-only", "HEAD"), b"")
        self.assertEqual(self.git("remote"), b"")
        self.assertEqual(secret.read_text(), "private")
        before = self.git("rev-parse", "HEAD")
        self.git("add", ".env")
        self.assertTrue(self.launch("0").startswith("http://127.0.0.1:"))
        self.assertEqual(self.launch(), "initialize")
        self.assertEqual(self.git("rev-parse", "HEAD"), before)
        self.assertEqual(self.git("diff", "--cached", "--name-only"), b".env")

    def test_no_implicit_init(self):
        for mode in ("0", "--execute", "--open:0"):
            self.assertIn(self.launch(mode), ("project", "initialize"))
            self.assertFalse((self.root / ".git").exists())
        self.assertEqual(self.launch(root=self.home), "initialize")
        self.assertFalse((self.home / ".git").exists())

    def test_nested_and_unborn(self):
        self.git("init", "-q")
        child = self.root / "inner"
        child.mkdir()
        self.assertEqual(self.launch(root=child), "nested")
        self.assertFalse((child / ".git").exists())
        self.assertEqual(self.launch("0"), "project")
        self.assertEqual(self.git("branch"), b"")

    def test_bare_and_broken_metadata(self):
        self.git("init", "--bare", "-q")
        self.assertEqual(self.launch(), "initialize")
        self.assertFalse((self.root / ".git").exists())
        child = self.home / "broken"
        child.mkdir()
        (child / ".git").symlink_to("missing")
        self.assertEqual(self.launch(root=child), "initialize")
        self.assertTrue((child / ".git").is_symlink())
