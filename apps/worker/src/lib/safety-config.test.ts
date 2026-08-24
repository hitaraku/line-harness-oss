import { describe, expect, test } from 'vitest';
import { readSafetyConfig } from './safety-config.js';

/**
 * The guardrails are opt-in, which only holds if an unconfigured deployment
 * reads as "everything off" and a malformed value fails closed rather than
 * half-on.
 */
describe('readSafetyConfig', () => {
  test('an empty environment turns nothing on', () => {
    expect(readSafetyConfig({})).toEqual({
      auditLogEnabled: false,
      dataRetentionDays: null,
      approvalThreshold: null,
      dailyBroadcastLimit: null,
      requireSendConfirmation: false,
      rbacEnabled: false,
    });
  });

  test('accepts the spellings an operator is likely to type', () => {
    for (const value of ['true', 'TRUE', ' True ', '1', 'yes', 'on']) {
      expect(readSafetyConfig({ AUDIT_LOG_ENABLED: value }).auditLogEnabled).toBe(true);
    }
  });

  test('a typo leaves the feature off rather than half-enabled', () => {
    for (const value of ['ture', 'enabled', 'false', '0', '']) {
      expect(readSafetyConfig({ AUDIT_LOG_ENABLED: value }).auditLogEnabled).toBe(false);
    }
  });

  test('numeric limits parse when positive', () => {
    const config = readSafetyConfig({
      DATA_RETENTION_DAYS: '90',
      APPROVAL_THRESHOLD: '100',
      DAILY_BROADCAST_LIMIT: '10',
    });
    expect(config.dataRetentionDays).toBe(90);
    expect(config.approvalThreshold).toBe(100);
    expect(config.dailyBroadcastLimit).toBe(10);
  });

  test('zero, negative, and non-numeric limits read as unconfigured', () => {
    // A cap of 0 would block every send, which is never what setting a limit
    // means — treating it as "unset" keeps a fat-fingered value from taking
    // delivery down.
    for (const value of ['0', '-5', 'abc', '']) {
      expect(readSafetyConfig({ DAILY_BROADCAST_LIMIT: value }).dailyBroadcastLimit).toBeNull();
    }
  });
});
