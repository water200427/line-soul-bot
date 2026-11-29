"""Unit tests for soul_sidecar.py (compatible with both `uv run pytest` and `python -m unittest`)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SIDECAR_DIR = Path(__file__).resolve().parent.parent
if str(SIDECAR_DIR) not in sys.path:
    sys.path.insert(0, str(SIDECAR_DIR))

import soul_sidecar  # noqa: E402


class TestSoulSidecar(unittest.TestCase):
    def test_parse_tagged_output_extracts_reply_and_memory(self) -> None:
        raw = (
            "<BOT_REPLY>\n"
            "這個方案看起來不錯|||不過記憶體上限要留意一下\n"
            "</BOT_REPLY>\n"
            "<MEMORY_UPDATE>\n"
            "• 小明正在寫分散式系統論文\n"
            "</MEMORY_UPDATE>"
        )
        reply, mem = soul_sidecar.parse_tagged_output(raw)
        self.assertEqual(reply, "這個方案看起來不錯|||不過記憶體上限要留意一下")
        self.assertEqual(mem, "• 小明正在寫分散式系統論文")

    def test_parse_tagged_output_ignores_unchanged_memory(self) -> None:
        raw = "<BOT_REPLY>沒問題，等等幫你看</BOT_REPLY>\n<MEMORY_UPDATE>UNCHANGED</MEMORY_UPDATE>"
        reply, mem = soul_sidecar.parse_tagged_output(raw)
        self.assertEqual(reply, "沒問題，等等幫你看")
        self.assertIsNone(mem)

    def test_parse_tagged_output_graceful_fallback_without_tags(self) -> None:
        raw = "直接回的一段話\n<MEMORY_UPDATE>UNCHANGED</MEMORY_UPDATE>"
        reply, mem = soul_sidecar.parse_tagged_output(raw)
        self.assertEqual(reply, "直接回的一段話")
        self.assertIsNone(mem)

    def test_build_soul_prompt_inherits_worker_persona(self) -> None:
        job = {
            "is_group": 1,
            "sender_name": "Alice",
            "command": "deep",
            "user_prompt": "比較 Raft 跟 Paxos",
            "memory_text": "• Alice 是資工碩士",
            "history_json": "[]",
            "members_json": '[{"user_id":"U1","display_name":"Alice"}]',
            "bot_profile_json": (
                '{"botName":"阿哲","personaBlock":"• 你的名字叫「阿哲」，嘴硬心軟的損友。"}'
            ),
        }
        prompt, bot_name = soul_sidecar.build_soul_prompt(job, None)
        self.assertEqual(bot_name, "阿哲")
        self.assertIn("阿哲", prompt)
        self.assertIn("嘴硬心軟的損友", prompt)
        self.assertIn("比較 Raft 跟 Paxos", prompt)
        self.assertIn("<BOT_REPLY>", prompt)
        self.assertIn("<MEMORY_UPDATE>", prompt)

    def test_resolve_model_id_uses_map_and_fallback(self) -> None:
        cfg = {"model_map": dict(soul_sidecar.DEFAULT_MODEL_MAP)}
        self.assertEqual(soul_sidecar.resolve_model_id(cfg, "claude", "deep"), "claude-sonnet-5-5-medium")
        self.assertEqual(soul_sidecar.resolve_model_id(cfg, "unknown", "deep"), "gemini-4-neon-medium")


if __name__ == "__main__":
    unittest.main()
