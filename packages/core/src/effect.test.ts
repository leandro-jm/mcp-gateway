import { describe, expect, it } from 'vitest';
import { annotationsFromEffect, effectFromAnnotations, effectiveEffect, isHighRisk, maxEffect } from './effect';

describe('tool effect (ADR-031)', () => {
  it('derives the MCP hints from the effect', () => {
    expect(annotationsFromEffect('read')).toEqual({ readOnlyHint: true });
    expect(annotationsFromEffect('write', { idempotentHint: true })).toEqual({ readOnlyHint: false, idempotentHint: true });
    expect(annotationsFromEffect('external')).toEqual({ readOnlyHint: false, openWorldHint: true });
    expect(annotationsFromEffect('destructive')).toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(annotationsFromEffect('financial')).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    // stale hints in the base never survive the effect
    expect(annotationsFromEffect('write', { readOnlyHint: true, destructiveHint: true })).toEqual({ readOnlyHint: false });
  });

  it('orders effects by severity', () => {
    expect(maxEffect(['read', 'external', 'write'])).toBe('external');
    expect(maxEffect(['destructive', 'financial'])).toBe('financial');
    expect(maxEffect([])).toBe('read');
    expect(['read', 'write'].map((e) => isHighRisk(e as 'read'))).toEqual([false, false]);
    expect(['external', 'destructive', 'financial'].every((e) => isHighRisk(e as 'read'))).toBe(true);
  });

  it('maps legacy annotations and applies valid overrides only', () => {
    expect(effectFromAnnotations({ readOnlyHint: true })).toBe('read');
    expect(effectFromAnnotations({ destructiveHint: true })).toBe('destructive');
    expect(effectFromAnnotations({})).toBe('write');
    expect(effectiveEffect('write', { effect: 'financial' })).toBe('financial');
    expect(effectiveEffect('write', { effect: 'nope' })).toBe('write');
    expect(effectiveEffect('write', {})).toBe('write');
  });
});
