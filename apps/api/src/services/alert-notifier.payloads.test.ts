import { describe, it, expect } from 'vitest';
import { buildDiscordPayload, buildSlackPayload, buildTelegramText } from './alert-notifier.js';

describe('buildDiscordPayload', () => {
  it('embeds title, message and event with the right severity color', () => {
    const payload = buildDiscordPayload('CPU high', 'cpu > 90%', 'CRITICAL', 'alert.fired') as {
      embeds: Array<{ title: string; description: string; color: number }>;
    };
    expect(payload.embeds).toHaveLength(1);
    expect(payload.embeds[0].title).toBe('[ALERT.FIRED] CPU high');
    expect(payload.embeds[0].description).toBe('cpu > 90%');
    expect(payload.embeds[0].color).toBe(0xdc2626); // red-600
  });

  it('maps INFO to blue and unknown severities to the neutral fallback', () => {
    const info = buildDiscordPayload('t', 'm', 'INFO', 'e') as {
      embeds: Array<{ color: number }>;
    };
    expect(info.embeds[0].color).toBe(0x2563eb); // blue-600
    const unknown = buildDiscordPayload('t', 'm', 'UNKNOWN', 'e') as {
      embeds: Array<{ color: number }>;
    };
    expect(unknown.embeds[0].color).toBe(0x6b7280); // neutral fallback
  });
});

describe('buildSlackPayload', () => {
  it('marks CRITICAL with a rotating light emoji', () => {
    const payload = buildSlackPayload('Disk full', 'no space', 'CRITICAL', 'alert.fired') as {
      text: string;
    };
    expect(payload.text).toContain(':rotating_light:');
    expect(payload.text).toContain('[ALERT.FIRED] Disk full');
    expect(payload.text).toContain('no space');
  });

  it('uses the info emoji for low severities', () => {
    const payload = buildSlackPayload('t', 'm', 'INFO', 'e') as { text: string };
    expect(payload.text).toContain(':information_source:');
  });
});

describe('buildTelegramText', () => {
  it('renders markdown with severity emoji and escapes markdown chars', () => {
    const text = buildTelegramText('CPU [high]', 'usage_90%', 'WARNING', 'alert.fired');
    expect(text).toContain('⚠️');
    expect(text).toContain('CPU \\[high\\]');
    expect(text).toContain('usage\\_90%');
    expect(text).toContain('*[ALERT.FIRED]');
  });

  it('uses the siren for CRITICAL', () => {
    expect(buildTelegramText('t', 'm', 'CRITICAL', 'e')).toContain('🚨');
  });
});
