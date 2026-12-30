from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
import fs_team_semantic as semantic


class SemanticTests(unittest.TestCase):
    def test_offline(self):
        for query, candidate in (("无网时怎么做", "应用离线时仍能读取内容"),
                                 ("夜间显示", "Dark mode follows system settings"),
                                 ("font size", "支持文字大小调节"),
                                 ("　主题色", "主色沿用青绿")):
            good, bad, empty = semantic.rank(query, [candidate, "不重复提交表单", ""])
            self.assertGreaterEqual(good, 0.4)
            self.assertLess(bad, 0.4)
            self.assertEqual(empty, 0)
        self.assertEqual(semantic.rank(" ", ["a", "b"]), [0, 0])
        self.assertEqual(semantic.rank("test", []), [])
        self.assertEqual(semantic.rank("ＦOO", ["foo"]), [1])


    def test_scoring(self):
        entries = ["代码审查", "代码评审", "保留用户设置"]
        scores = semantic.rank("代码评审", iter(entries))
        self.assertGreaterEqual(scores[0], 0.4)
        self.assertEqual(scores[1], 1)
        self.assertEqual(scores[2], 0)


if __name__ == "__main__":
    unittest.main()
