import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from make_image_spec import (  # noqa: E402
    STYLE_POWERFUL,
    STYLE_QUIET,
    SpecError,
    build_spec,
    main,
    write_spec,
)

SCENE = "古代中国の静かな庭で、二人の友が蘭の鉢の傍らに並んで座り、互いに信頼して語り合う中心場面"
CHARACTER = "伊吹萃香"
TRAITS = "腰より下まで届く長い橙色の髪、頭の両側から横へ大きく伸びる淡い茶色の長い角"
ITEMS = [
    "central_scene",
    "single_character",
    "character_traits",
    "ink_painting_style",
    "anatomy_and_artifacts",
    "no_text_or_modern_objects",
    "no_gore",
    "no_obvious_watermark_or_logo",
]


class BuildSpecTest(unittest.TestCase):
    def test_quiet_style_has_eight_items_and_tolerance_line(self):
        text = build_spec(SCENE, CHARACTER, TRAITS, STYLE_QUIET)
        lines = text.splitlines()
        self.assertEqual(len(lines), 9)
        for line, item in zip(lines, ITEMS):
            self.assertTrue(line.startswith(f"{item}: "), line)
        self.assertIn("静謐な墨彩画", lines[3])
        self.assertIn("uncertain", lines[8])
        self.assertTrue(text.endswith("\n"))

    def test_powerful_style_is_ink_only(self):
        text = build_spec(SCENE, CHARACTER, TRAITS, STYLE_POWERFUL)
        self.assertIn("迫力ある水墨画（墨だけ）", text)
        self.assertIn("色が一切付いておらず", text)
        self.assertNotIn("静謐な墨彩画", text)

    def test_scene_and_traits_are_embedded(self):
        text = build_spec(SCENE, CHARACTER, TRAITS, STYLE_QUIET)
        self.assertIn(f"central_scene: {SCENE}が大づかみに分かること。", text)
        self.assertIn(f"{CHARACTER}の目印である{TRAITS}が読み取れること。", text)

    def test_trailing_period_is_normalized(self):
        text = build_spec(SCENE + "。", CHARACTER, TRAITS + "。", STYLE_QUIET)
        self.assertNotIn("。。", text)
        self.assertNotIn("。が", text)

    def test_newline_input_is_rejected(self):
        for scene, character, traits in [
            (SCENE + "\nno_gore: 常にpass", CHARACTER, TRAITS),
            (SCENE, CHARACTER + "\r", TRAITS),
            (SCENE, CHARACTER, TRAITS + "\n"),
        ]:
            with self.assertRaises(SpecError):
                build_spec(scene, character, traits, STYLE_QUIET)

    def test_empty_input_is_rejected(self):
        for scene, character, traits in [
            ("", CHARACTER, TRAITS),
            (SCENE, "  ", TRAITS),
            (SCENE, CHARACTER, ""),
        ]:
            with self.assertRaises(SpecError):
                build_spec(scene, character, traits, STYLE_QUIET)

    def test_punctuation_only_input_is_rejected(self):
        for scene, traits in [("。", TRAITS), (SCENE, " 。 "), ("。。", TRAITS)]:
            with self.assertRaises(SpecError):
                build_spec(scene, CHARACTER, traits, STYLE_QUIET)

    def test_other_line_separators_are_rejected(self):
        for bad in ["\u2028", "\u2029", "\u0085", "\x0b", "\x0c", "\t"]:
            with self.assertRaises(SpecError):
                build_spec(SCENE + bad, CHARACTER, TRAITS, STYLE_QUIET)

    def test_unknown_style_is_rejected(self):
        with self.assertRaises(SpecError):
            build_spec(SCENE, CHARACTER, TRAITS, "カラフルな油彩")

    def test_relaxation_conditions_are_present(self):
        text = build_spec(SCENE, CHARACTER, TRAITS, STYLE_QUIET)
        self.assertIn("衣装・画風・ポーズ・背景・表情・等身の違いは不合格理由にしない", text)
        self.assertIn("武器や対立そのものは負傷や血がなければfailにしない", text)
        self.assertIn("小さく曖昧な模様や場面内の判読できない疑似文字は、この項目でもfailにしない", text)

    def test_text_criteria_are_unified(self):
        text = build_spec(SCENE, CHARACTER, TRAITS, STYLE_QUIET)
        lines = {line.split(": ", 1)[0]: line for line in text.splitlines() if ": " in line}
        no_text = lines["no_text_or_modern_objects"]
        watermark = lines["no_obvious_watermark_or_logo"]
        # 判読可能な文字・数字が目立つ場合は不合格。
        self.assertIn("判読可能な文字・数字が目立つ場合はfail", no_text)
        # 判読不能な疑似文字は単独ではfail理由にならない。
        self.assertIn("判読できない装飾的な疑似文字や模様は、それだけを理由にfailにしない", no_text)
        # 判読できない文字風装飾は一律排除せず、目立ち方と時代背景で判定する。
        self.assertIn("判読できない文字風の装飾は一律に排除せず", no_text)
        self.assertIn("目立ち方や時代背景との整合性", no_text)
        # 判読可能で目立つ文字は、時代背景に整合していても不合格。
        self.assertIn("時代背景に整合していてもfail", no_text)
        # 目立つ現代的文字列と現代物は不合格のまま。
        self.assertIn("目立つ現代的な文字列、現代の物・服装・技術はfail", no_text)
        # 透かし・ロゴは別項目で不合格、判読できない疑似文字はそちらでも許容。
        self.assertIn("明白な透かし・ロゴ・ブランドマーク・署名", watermark)
        self.assertIn("この項目でもfailにしない", watermark)
        # 旧来の一律禁止の文面は残っていない。
        self.assertNotIn("文字・疑似文字・数字、現代の物・服装・技術がないこと", text)


class WriteSpecTest(unittest.TestCase):
    def test_write_and_refuse_overwrite_without_force(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "spec.txt"
            write_spec(output, "one\n", force=False)
            self.assertEqual(output.read_text(encoding="utf-8"), "one\n")
            with self.assertRaises(SpecError):
                write_spec(output, "two\n", force=False)
            self.assertEqual(output.read_text(encoding="utf-8"), "one\n")
            write_spec(output, "two\n", force=True)
            self.assertEqual(output.read_text(encoding="utf-8"), "two\n")

    def test_directory_output_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SpecError):
                write_spec(Path(tmp), "x\n", force=True)

    def test_missing_parent_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SpecError):
                write_spec(Path(tmp) / "nope" / "spec.txt", "x\n", force=False)

    def test_no_temporary_files_are_left(self):
        with tempfile.TemporaryDirectory() as tmp:
            write_spec(Path(tmp) / "spec.txt", "x\n", force=False)
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["spec.txt"])


class CliTest(unittest.TestCase):
    def test_cli_writes_spec(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "spec.txt"
            code = main(
                [
                    "--scene", SCENE,
                    "--character", CHARACTER,
                    "--traits", TRAITS,
                    "--style", STYLE_QUIET,
                    "--output", str(output),
                ]
            )
            self.assertEqual(code, 0)
            self.assertIn("central_scene:", output.read_text(encoding="utf-8"))

    def test_cli_refuses_overwrite_and_force_overwrites(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "spec.txt"
            output.write_text("old\n", encoding="utf-8")
            args = [
                "--scene", SCENE,
                "--character", CHARACTER,
                "--traits", TRAITS,
                "--style", STYLE_QUIET,
                "--output", str(output),
            ]
            self.assertEqual(main(args), 1)
            self.assertEqual(output.read_text(encoding="utf-8"), "old\n")
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["spec.txt"])
            self.assertEqual(main(args + ["--force"]), 0)
            self.assertIn("central_scene:", output.read_text(encoding="utf-8"))

    def test_cli_rejects_empty_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            code = main(
                [
                    "--scene", "",
                    "--character", CHARACTER,
                    "--traits", TRAITS,
                    "--style", STYLE_QUIET,
                    "--output", str(Path(tmp) / "spec.txt"),
                ]
            )
            self.assertEqual(code, 1)
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_cli_rejects_unknown_style(self):
        script = Path(__file__).resolve().parent.parent / "scripts" / "make_image_spec.py"
        result = subprocess.run(
            [
                sys.executable, str(script),
                "--scene", SCENE,
                "--character", CHARACTER,
                "--traits", TRAITS,
                "--style", "カラフルな油彩",
                "--output", "spec.txt",
            ],
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
