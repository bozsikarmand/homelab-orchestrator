import { describe, it, expect } from 'vitest';
import { parsePagination, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './pagination.js';

describe('parsePagination (F-P7-001)', () => {
  it('returns defaults when no query params are given', () => {
    const result = parsePagination({});
    expect(result.page).toBe(1);
    expect(result.limit).toBe(DEFAULT_PAGE_SIZE);
    expect(result.skip).toBe(0);
    expect(result.offset).toBe(0);
    expect(result.take).toBe(DEFAULT_PAGE_SIZE);
  });

  it('parses page and limit from query strings', () => {
    const result = parsePagination({ page: '3', limit: '10' });
    expect(result.page).toBe(3);
    expect(result.limit).toBe(10);
    expect(result.skip).toBe(20);
    expect(result.offset).toBe(20);
    expect(result.take).toBe(10);
  });

  it('respects an explicit offset parameter', () => {
    const result = parsePagination({ offset: '50', limit: '5' });
    expect(result.skip).toBe(50);
    expect(result.offset).toBe(50);
    expect(result.limit).toBe(5);
  });

  it('clamps limit to MAX_PAGE_SIZE', () => {
    const result = parsePagination({ limit: '500' });
    expect(result.limit).toBe(MAX_PAGE_SIZE);
    expect(result.take).toBe(MAX_PAGE_SIZE);
  });

  it('supports custom default and max limits', () => {
    const result = parsePagination({}, { defaultLimit: 500, maxLimit: 1000 });
    expect(result.limit).toBe(500);
    expect(parsePagination({ limit: '2000' }, { defaultLimit: 500, maxLimit: 1000 }).limit).toBe(
      1000
    );
  });

  it('rejects invalid values and falls back to defaults', () => {
    expect(parsePagination({ page: '-1', limit: '0' }).page).toBe(1);
    expect(parsePagination({ page: 'foo', limit: 'bar' }).limit).toBe(DEFAULT_PAGE_SIZE);
  });
});
