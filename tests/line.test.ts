import { describe, expect, it } from 'vitest';
import {
  buildLineBubblePayload,
  splitBubblesForLine,
  timingSafeEqual,
  verifyLineSignature,
} from '../src/line';
import type { RoomMember } from '../src/types';

const MEMBERS: RoomMember[] = [
  { user_id: 'U111', display_name: 'Alice' },
  { user_id: 'U222', display_name: 'Bob' },
];

describe('line utilities', () => {
  it('converts [[@index]] and [[@all]] to LINE textV2 substitution and escapes braces', () => {
    const res = buildLineBubblePayload('[[@1]] 幫我看一下 {JSON}，順便叫 [[@all]] 吃飯', {
      allowMention: true,
      members: MEMBERS,
      validUserIds: new Set(['U111', 'U222']),
      quoteToken: 'qt-123',
    });

    expect(res.usedTextV2).toBe(true);
    expect(res.mentionCount).toBe(2);
    expect(res.readableText).toBe('@Alice 幫我看一下 {JSON}，順便叫 @All 吃飯');
    expect(res.primaryMessage).toEqual({
      type: 'textV2',
      text: '{m0} 幫我看一下 {{JSON}}，順便叫 {m1} 吃飯',
      quoteToken: 'qt-123',
      substitution: {
        m0: { type: 'mention', mentionee: { type: 'user', userId: 'U111' } },
        m1: { type: 'mention', mentionee: { type: 'all' } },
      },
    });
  });

  it('degrades to plain text when user is no longer in validUserIds or mentions disabled', () => {
    const res = buildLineBubblePayload('[[@2]] 起床了', {
      allowMention: true,
      members: MEMBERS,
      validUserIds: new Set(['U111']),
    });

    expect(res.usedTextV2).toBe(false);
    expect(res.mentionCount).toBe(0);
    expect(res.primaryMessage).toEqual({ type: 'text', text: '@Bob 起床了' });
  });

  it('splits bubbles on ||| and caps at 5 LINE messages', () => {
    const bubbles = splitBubblesForLine('1 ||| 2 ||| 3 ||| 4 ||| 5 ||| 6');
    expect(bubbles).toEqual(['1', '2', '3', '4', '5']);
  });

  it('validates HMAC-SHA256 LINE Webhook signatures correctly', async () => {
    const secret = 'test-channel-secret';
    const body = JSON.stringify({ destination: 'Ubot', events: [] });
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
    const validSig = btoa(String.fromCharCode(...new Uint8Array(mac)));

    expect(await verifyLineSignature(body, validSig, secret)).toBe(true);
    expect(await verifyLineSignature(body, 'invalid-signature', secret)).toBe(false);
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
  });
});
