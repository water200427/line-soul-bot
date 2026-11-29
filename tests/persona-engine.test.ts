import { describe, expect, it } from 'vitest';
import {
  buildSidecarPersonaBlock,
  buildSystemPrompt,
  resolvePersona,
  resolveRuntimeFeatures,
} from '../src/persona-engine';

describe('persona-engine', () => {
  it('merges preset defaults with partial overrides and interpolates {{name}}', () => {
    const persona = resolvePersona({
      preset: 'sharp-buddy',
      name: '小麥',
      temperature: 0.8,
      tools: { twWatchlist: ['2330', '0050'] },
    });

    expect(persona.id).toBe('sharp-buddy');
    expect(persona.name).toBe('小麥');
    expect(persona.temperature).toBe(0.8);
    expect(persona.triggerKeywords).toContain('小麥');
    expect(persona.identityReplyHint).toContain('小麥');
    expect(persona.identityReplyHint).not.toContain('{{name}}');
    expect(persona.tools.twWatchlist).toEqual(['2330', '0050']);
    expect(persona.tools.weather).toBe(true);
  });

  it('prefers BOT_TRIGGER_KEYWORDS env override when provided', () => {
    const persona = resolvePersona({ preset: 'lazy-friend', name: '小悠' }, '測試詞, /go');
    expect(persona.triggerKeywords).toEqual(['測試詞', '/go']);
  });

  it('resolves free and paid runtime feature flags automatically', () => {
    const freeFeatures = resolveRuntimeFeatures({ API_TIER: 'free' });
    expect(freeFeatures.apiTier).toBe('free');
    expect(freeFeatures.googleSearchEnabled).toBe(false);
    expect(freeFeatures.autoMemoryEnabled).toBe(false);

    const paidFeatures = resolveRuntimeFeatures({ API_TIER: 'paid' });
    expect(paidFeatures.apiTier).toBe('paid');
    expect(paidFeatures.googleSearchEnabled).toBe(true);
    expect(paidFeatures.autoMemoryEnabled).toBe(true);
    expect(paidFeatures.deepModel).toBe('gemini-3.1-pro-preview');

    // 手動覆寫應優先於 auto
    const forced = resolveRuntimeFeatures({
      API_TIER: 'free',
      ENABLE_GOOGLE_SEARCH: 'true',
      AUTO_MEMORY_ENABLED: 'true',
    });
    expect(forced.googleSearchEnabled).toBe(true);
    expect(forced.autoMemoryEnabled).toBe(true);
  });

  it('builds system prompt with avatar awareness, group mentions, and anti-hallucination rules', () => {
    const persona = resolvePersona({ preset: 'lazy-friend', name: '小悠' });
    const prompt = buildSystemPrompt({
      persona,
      isGroup: true,
      mode: 'chat',
      hasLiveOrWebSearch: true,
      hasMentionableMembers: true,
      botProfile: {
        display_name: '小悠',
        avatar_url: 'https://example.com/a.jpg',
        avatar_description: '戴著圓框眼鏡喝黑咖啡的插畫角色',
        previous_avatar_description: '抱著貓咪打哈欠的頭像',
        status_message: '測試狀態中。',
        avatar_updated_at: Date.now(),
        last_checked_at: Date.now(),
      },
    });

    expect(prompt).toContain('你的名字叫「小悠」');
    expect(prompt).toContain('戴著圓框眼鏡喝黑咖啡的插畫角色');
    expect(prompt).toContain('抱著貓咪打哈欠的頭像');
    expect(prompt).toContain('測試狀態中。');
    expect(prompt).toContain('[[@編號]]');
    expect(prompt).toContain('無法主動私訊或私敲');
    expect(prompt).toContain('|||');
  });

  it('generates consistent sidecar persona block without hardcoded persona names', () => {
    const persona = resolvePersona({ preset: 'calm-partner', name: '米拉' });
    const block = buildSidecarPersonaBlock(persona, null, false);
    expect(block).toContain('米拉');
    expect(block).toContain('認真模式調整');
    expect(block).not.toContain('小可');
  });
});
