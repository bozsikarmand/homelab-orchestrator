import { describe, it, expect } from 'vitest';
import { extractVersion } from './lifecycle.js';

// Patterns mirror the call sites in getInstalledVersions()
const APEX_PATTERN = /(\d+\.\d+\.\d+\.\d+\.\d+)/;
const SEMVER_PATTERN = /(\d+\.\d+\.\d+)/;
const ORACLE_PATTERN = /oracle-(?:ai-)?database-(?:free|xe)-([0-9]+[a-z]+)/i;

describe('extractVersion', () => {
  it('parses the APEX version_no (5-part) from sqlplus output', () => {
    expect(extractVersion('\n24.2.0.24.11\n', APEX_PATTERN)).toBe('24.2.0.24.11');
  });

  it('parses ORDS 5-part versions and falls back to 3-part', () => {
    expect(extractVersion('Picked up JAVA_TOOL_OPTIONS: \n25.1.2.3.4\n', APEX_PATTERN)).toBe(
      '25.1.2.3.4'
    );
    expect(extractVersion('25.1.2\n', SEMVER_PATTERN)).toBe('25.1.2');
  });

  it('parses the Tomcat version from version.sh output', () => {
    expect(
      extractVersion('Using CATALINA_BASE: /opt/tomcat\nServer version: 10.1.34\n', SEMVER_PATTERN)
    ).toBe('10.1.34');
  });

  it('parses the Oracle DB marketing version from the rpm package name', () => {
    expect(extractVersion('oracle-database-free-23ai-1.0-1.el9.x86_64', ORACLE_PATTERN)).toBe(
      '23ai'
    );
    expect(
      extractVersion('oracle-ai-database-free-26ai-23.26.0-1.el9.x86_64', ORACLE_PATTERN)
    ).toBe('26ai');
    expect(extractVersion('oracle-database-xe-21c-1.0-1.ol8.x86_64', ORACLE_PATTERN)).toBe('21c');
    expect(extractVersion('oracle-database-xe-19c-1.0-1.el7.x86_64', ORACLE_PATTERN)).toBe('19c');
  });

  it('returns null when the pattern does not match', () => {
    expect(extractVersion('unknown', SEMVER_PATTERN)).toBeNull();
  });

  it('without a pattern returns the trimmed output, or null when empty', () => {
    expect(extractVersion('  some output \n')).toBe('some output');
    expect(extractVersion('   ')).toBeNull();
  });
});
