import { describe, expect, it } from 'vitest';
import { formatForLine } from '../src/gemini';
import { canUsePowerCommands, checkShouldReply, parsePowerCommand } from '../src/index';
import { resolvePersona } from '../src/persona-engine';

describe('commands & trigger routing', () => {
  const persona = resolvePersona({ preset: 'lazy-friend', name: '小悠' });

  it('triggers in group on keyword, mention, reply-to-bot, or slash command, and stays silent otherwise', () => {
    expect(checkShouldReply('大家晚上吃什麼', true, undefined, false, persona).shouldReply).toBe(
      false
    );

    const kw = checkShouldReply('小悠，今晚吃拉麵好嗎', true, undefined, false, persona);
    expect(kw.shouldReply).toBe(true);
    expect(kw.reason).toBe('keyword');
    expect(kw.cleanedText).toBe('今晚吃拉麵好嗎');

    const reply = checkShouldReply('那間在哪裡', true, undefined, true, persona);
    expect(reply.shouldReply).toBe(true);
    expect(reply.reason).toBe('reply_to_bot');

    const cmd = checkShouldReply('/whoami', true, undefined, false, persona);
    expect(cmd.shouldReply).toBe(true);
    expect(cmd.reason).toBe('command');

    // 私聊管理指令在群組不應觸發
    const adminInGroup = checkShouldReply('/benchmark', true, undefined, false, persona);
    expect(adminInGroup.shouldReply).toBe(false);
  });

  it('parses /think and /deep commands with optional model alias', () => {
    expect(parsePowerCommand('/think 幫我比較 Rust 跟 Go')).toEqual({
      command: 'think',
      requestedModel: 'think',
      prompt: '幫我比較 Rust 跟 Go',
    });

    expect(parsePowerCommand('/deep claude 幫我檢視這份系統架構')).toEqual({
      command: 'deep',
      requestedModel: 'claude',
      prompt: '幫我檢視這份系統架構',
    });

    expect(parsePowerCommand('/想 high 這個演算法複雜度怎麼算')).toEqual({
      command: 'think',
      requestedModel: 'hydrogen-high',
      prompt: '這個演算法複雜度怎麼算',
    });
  });

  it('enforces power command whitelist safely', () => {
    // 未設白名單：私聊放行、群組鎖定
    expect(canUsePowerCommands({}, 'U1', false)).toBe(true);
    expect(canUsePowerCommands({}, 'U1', true)).toBe(false);

    // 設 *：全體開放
    expect(canUsePowerCommands({ BOT_ADMIN_USER_IDS: '*' }, 'U99', true)).toBe(true);

    // 指定清單
    expect(canUsePowerCommands({ BOT_ADMIN_USER_IDS: 'U1, U2' }, 'U2', true)).toBe(true);
    expect(canUsePowerCommands({ BOT_ADMIN_USER_IDS: 'U1, U2' }, 'U3', true)).toBe(false);
  });

  it('cleans markdown syntax while preserving ||| bubble separators', () => {
    const cleaned = formatForLine('### 重點\n**第一點** 很重要 ||| * 第二點也行');
    expect(cleaned).toBe('▸ 重點\n第一點 很重要|||• 第二點也行');
  });
});
