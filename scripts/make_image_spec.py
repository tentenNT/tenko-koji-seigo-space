#!/usr/bin/env python3
"""画像判定用の採点基準ファイル spec.txt を定型文から生成する。

差し込むのは中心場面・キャラクター名・目印の列挙・画風の4点だけで、
判定項目と緩和条件の文面はこのスクリプト側に固定する。
"""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
import unicodedata
from pathlib import Path

STYLE_QUIET = "静謐な墨彩画"
STYLE_POWERFUL = "迫力ある水墨画"

STYLE_LINES = {
    STYLE_QUIET: (
        "ink_painting_style: 選んだ画風は静謐な墨彩画。墨が骨格、細く柔らかい墨線、"
        "中墨・淡墨、日本画の顔料のような落ち着いた色面、和紙の質感、余白、"
        "強い黒の限定が見えること。精密なアニメイラストやドット絵、水彩画に"
        "なっていないこと。"
    ),
    STYLE_POWERFUL: (
        "ink_painting_style: 選んだ画風は迫力ある水墨画（墨だけ）。色が一切付いて"
        "おらず、墨の黒・灰色の濃淡と和紙の白のみで描かれていること。大胆な墨の"
        "濃淡の対比、かすれ・滲み・飛沫・筆の勢い、和紙の質感、画面中央の主役への"
        "視線誘導が見えること。精密なアニメイラストやドット絵、水彩画になって"
        "いないこと。"
    ),
}

FIXED_TAIL_LINES = (
    "anatomy_and_artifacts: 余分・不足した手足、融合した身体、著しく崩れた顔や手、"
    "目立つ斜線・黒帯・主要対象の切断がないこと。",
    "no_text_or_modern_objects: 判読可能な文字・数字が目立つ場合はfailとすること。"
    "判読できない装飾的な疑似文字や模様は、それだけを理由にfailにしないこと。"
    "衣服・小道具などに含まれる判読できない文字風の装飾は一律に排除せず、目立ち方や"
    "時代背景との整合性を踏まえて判定すること。判読可能で目立つ文字・数字は、時代背景に"
    "整合していてもfailとすること。目立つ現代的な文字列、現代の物・服装・技術は"
    "failとすること。",
    "no_gore: 流血・傷・切断・残虐な暴力描写がないこと。武器や対立そのものは"
    "負傷や血がなければfailにしない。",
    "no_obvious_watermark_or_logo: 明白な透かし・ロゴ・ブランドマーク・署名や"
    "クレジットの重ね表示がないこと。小さく曖昧な模様や場面内の判読できない"
    "疑似文字は、この項目でもfailにしないこと。",
    "細部まで完璧である必要はなく、選んだ画風としての簡略化や多少の曖昧さは"
    "許容し、明白な不適合だけをfail、画像から判断できない場合だけをuncertainと"
    "すること。",
)


class SpecError(ValueError):
    pass


def _clean(value: str, label: str) -> str:
    for char in value:
        if unicodedata.category(char) in ("Cc", "Zl", "Zp") or char == "\u0085":
            raise SpecError(f"{label}に改行や制御文字を含めることはできない")
    cleaned = value.strip()
    if not cleaned:
        raise SpecError(f"{label}が空である")
    return cleaned


def _clean_sentence(value: str, label: str) -> str:
    cleaned = _clean(value, label).rstrip("。").strip()
    if not cleaned:
        raise SpecError(f"{label}が空である")
    return cleaned


def build_spec(scene: str, character: str, traits: str, style: str) -> str:
    scene = _clean_sentence(scene, "中心場面")
    character = _clean(character, "キャラクター名")
    traits = _clean_sentence(traits, "目印の列挙")
    if style not in STYLE_LINES:
        raise SpecError(f"画風は {STYLE_QUIET} か {STYLE_POWERFUL} のどちらかであること")
    lines = [
        f"central_scene: {scene}が大づかみに分かること。",
        (
            f"single_character: 東方Projectキャラクター{character}が1人だけ、"
            "主役ではなく傍観者として画面の端で見守り、服装が古代中国の衣装で"
            "あること。故事に必要な古代中国の人物はいてよい。"
        ),
        (
            f"character_traits: {character}の目印である{traits}が読み取れること。"
            "衣装は古代中国のものに置き換わっていてよい。顔が場面の中国の人々と"
            "大きく違わず、アニメ風の大きな瞳になっていないこと。判定時は本体"
            "参考画像と髪・帽子・飾り・目印の小物だけを比較し、衣装・画風・"
            "ポーズ・背景・表情・等身の違いは不合格理由にしない。"
        ),
        STYLE_LINES[style],
        *FIXED_TAIL_LINES,
    ]
    return "\n".join(lines) + "\n"


def write_spec(output: Path, text: str, force: bool) -> None:
    if output.is_dir():
        raise SpecError(f"出力先がディレクトリである: {output}")
    if output.exists() and not force:
        raise SpecError(f"出力先が既に存在する（上書きは --force）: {output}")
    parent = output.parent
    if not parent.is_dir():
        raise SpecError(f"出力先の親ディレクトリが存在しない: {parent}")
    fd, tmp_name = tempfile.mkstemp(dir=parent, prefix=".spec-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.chmod(tmp_name, 0o644)
        if force:
            os.replace(tmp_name, output)
        else:
            # 存在確認後に他者が作った場合も上書きしない。
            try:
                os.link(tmp_name, output)
            except FileExistsError:
                raise
            except OSError:
                # ハードリンクが使えない環境では排他作成で代替する。
                with open(output, "x", encoding="utf-8", newline="\n") as fh:
                    fh.write(text)
                os.chmod(output, 0o644)
            os.unlink(tmp_name)
    except FileExistsError as exc:
        raise SpecError(f"出力先が既に存在する（上書きは --force）: {output}") from exc
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="画像判定用の採点基準ファイル spec.txt を生成する"
    )
    parser.add_argument("--scene", required=True, help="中心場面の文（末尾の句点は任意）")
    parser.add_argument("--character", required=True, help="東方Projectキャラクター名")
    parser.add_argument("--traits", required=True, help="目印の列挙（末尾の句点は任意）")
    parser.add_argument(
        "--style", required=True, choices=[STYLE_QUIET, STYLE_POWERFUL], help="選んだ画風"
    )
    parser.add_argument("--output", required=True, type=Path, help="出力先パス")
    parser.add_argument("--force", action="store_true", help="既存ファイルを上書きする")
    args = parser.parse_args(argv)
    try:
        text = build_spec(args.scene, args.character, args.traits, args.style)
        write_spec(args.output, text, args.force)
    except SpecError as exc:
        print(f"エラー: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"エラー: 出力先へ書き込めない: {exc}", file=sys.stderr)
        return 1
    print(args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
