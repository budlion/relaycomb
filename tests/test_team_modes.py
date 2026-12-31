"""Offline contract and task snapshot checks for the three built-in development modes."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import fs_team_modes as modes
import fs_team_plugins as plugins
import fs_team_profiles as profiles


class DevelopmentModes(unittest.TestCase):
    def test_complete_manifests_and_examples(self):
        manifests = modes.modes()
        expected = {"app": "应用开发", "game-3d": "大型 3D 游戏开发", "board-game": "桌游开发"}
        self.assertEqual(len(manifests), len(expected))
        self.assertEqual({m["id"]: m["name"] for m in manifests}, expected)
        self.assertEqual(modes.examples().keys(), expected.keys())
        for manifest in manifests:
            with self.subTest(mode=manifest["id"]):
                self.assertEqual(plugins._validate(manifest), manifest)
                self.assertEqual(manifest["scope"], "auto")
                self.assertEqual(manifest["nodes"].keys(), profiles.GUIDES.keys())
                self.assertEqual(manifest["nodes"]["release"]["kind"], "local")
                self.assertTrue(modes.examples()[manifest["id"]].strip())
        for step in profiles.GUIDES:
            self.assertEqual(len({m["nodes"][step]["instructions"] for m in manifests}), 3)

    def test_independent_snapshots_preserve_review_order(self):
        for manifest in modes.modes():
            task = {"templates": {}, "mode": "serial"}
            plugins.apply(task, manifest)
            self.assertEqual(task["mode"], "serial")
            self.assertEqual(task["developmentTemplate"], manifest["id"])
            self.assertEqual(task["templateDigest"], plugins._digest(manifest))
            self.assertIn("lead", profiles.instructions(task, "ui", "codex"))
            self.assertIn("ui", profiles.instructions(task, "ui", "codex"))
            task["templates"]["core"]["name"] = "临时修改"
        self.assertTrue(all(m["nodes"]["core"]["name"] != "临时修改" for m in modes.modes()))

    def test_evidence_limits(self):
        qa = {m["id"]: m["nodes"]["qa"]["instructions"] for m in modes.modes()}
        self.assertIn("缺实机数据", qa["game-3d"])
        self.assertIn("缺盲测记录", qa["board-game"])
        for instructions in qa.values():
            self.assertIn("待验证", instructions)


if __name__ == "__main__":
    unittest.main()
