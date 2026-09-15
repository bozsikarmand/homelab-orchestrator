import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, render, screen } from '@testing-library/react';
import { ThemeProvider, useTheme } from './theme';

function mockMatchMedia(matches: boolean) {
  const listeners = new Map<string, (e: unknown) => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches,
      media: query,
      addEventListener: (event: string, cb: (e: unknown) => void) => listeners.set(event, cb),
      removeEventListener: (event: string) => listeners.delete(event),
      dispatchChange: (newMatches: boolean) => {
        const cb = listeners.get('change');
        if (cb) cb({ matches: newMatches });
      },
    }))
  );
}

function Consumer() {
  const { theme, resolved } = useTheme();
  return (
    <span>
      {theme}/{resolved}
    </span>
  );
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to system and resolves via matchMedia', () => {
    mockMatchMedia(true);
    const { result } = renderHook(() => useTheme(), { wrapper: ThemeProvider });
    expect(result.current.theme).toBe('system');
    expect(result.current.resolved).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('persists explicit choices to localStorage and the html class', () => {
    mockMatchMedia(false);
    const { result } = renderHook(() => useTheme(), { wrapper: ThemeProvider });

    act(() => result.current.setTheme('dark'));
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    act(() => result.current.setTheme('light'));
    expect(result.current.resolved).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('restores the stored theme on mount', () => {
    localStorage.setItem('theme', 'dark');
    mockMatchMedia(false);
    render(<Consumer />, { wrapper: ThemeProvider });
    expect(screen.getByText('dark/dark')).toBeInTheDocument();
  });

  it('useTheme throws outside the provider', () => {
    expect(() => renderHook(() => useTheme())).toThrow(/within ThemeProvider/);
  });
});
