import { describe, expect, test } from 'vitest';
import { parseResource } from './audit-log.js';

/**
 * The audit log is only useful if "what was acted on" is right. A sub-action
 * word recorded as a resource id turns the log into noise exactly when someone
 * is trying to reconstruct an incident.
 */
describe('parseResource', () => {
  test('extracts the resource type from an API path', () => {
    expect(parseResource('/api/broadcasts')).toEqual({
      resourceType: 'broadcasts',
      resourceId: null,
    });
  });

  test('extracts the id from a path that addresses one record', () => {
    expect(parseResource('/api/broadcasts/9f1c2e40-1234-4a2b-8c7d-aabbccddeeff/send')).toEqual({
      resourceType: 'broadcasts',
      resourceId: '9f1c2e40-1234-4a2b-8c7d-aabbccddeeff',
    });
  });

  test('does not mistake a sub-action for an id', () => {
    expect(parseResource('/api/segments/count')).toEqual({
      resourceType: 'segments',
      resourceId: null,
    });
    expect(parseResource('/api/broadcasts/dedup-preview')).toEqual({
      resourceType: 'broadcasts',
      resourceId: null,
    });
  });

  test('handles a path with no /api prefix', () => {
    expect(parseResource('/webhook')).toEqual({
      resourceType: 'webhook',
      resourceId: null,
    });
  });

  test('an empty path is recorded as unknown rather than throwing', () => {
    expect(parseResource('/')).toEqual({ resourceType: 'unknown', resourceId: null });
  });
});
