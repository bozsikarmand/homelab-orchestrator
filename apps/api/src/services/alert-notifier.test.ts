import { describe, it, expect } from 'vitest';
import { buildDiscordPayload, buildSlackPayload, buildTelegramText } from './alert-notifier.js';

describe('buildDiscordPayload', () => {
  it('builds an embed with severity color', () => {
    const p = buildDiscordPayload('DB Down', 'apex_db_up is 0', 'CRITICAL', 'fired') as any;
    expect(p.embeds).toHaveLength(1);
    expect(p.embeds[0].title).toBe('[FIRED] DB Down');
    expect(p.embeds[0].description).toBe('apex_db_up is 0');
    expect(p.embeds[0].color).toBe(0xdc2626);
  });

  it('falls back to gray for unknown severity', () => {
    const p = buildDiscordPayload('t', 'm', 'UNKNOWN', 'fired') as any;
    expect(p.embeds[0].color).toBe(0x6b7280);
  });
});

describe('buildSlackPayload', () => {
  it('includes severity emoji and event marker', () => {
    const p = buildSlackPayload('Disk', 'disk > 85%', 'WARNING', 'fired') as any;
    expect(p.text).toContain(':warning:');
    expect(p.text).toContain('[FIRED] Disk');
    expect(p.text).toContain('disk > 85%');
  });
});

describe('buildTelegramText', () => {
  it('includes emoji, title and message', () => {
    const text = buildTelegramText('DB Down', 'sessions 0', 'CRITICAL', 'fired');
    expect(text).toContain('🚨');
    expect(text).toContain('[FIRED] DB Down');
    expect(text).toContain('sessions 0');
  });

  it('escapes markdown special characters', () => {
    const text = buildTelegramText('a_b*c', 'x[y]', 'INFO', 'fired');
    expect(text).toContain('a\\_b\\*c');
    expect(text).toContain('x\\[y\\]');
  });
});
