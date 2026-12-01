import { describe, expect, it } from 'vitest';

import {
  SIGN_ORDER_SESSION_KEY,
  captureSignOrderFromUrl,
  oldSignOrderRequested,
} from './signOrderSwitch';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('sign order switch (temporary A/B)', () => {
  it('defaults to the fix when no link was used', () => {
    const storage = memoryStorage();
    captureSignOrderFromUrl('?q=myname', storage);
    expect(oldSignOrderRequested(storage)).toBe(false);
  });

  it('?sign-order=old selects the old order for the tab', () => {
    const storage = memoryStorage();
    captureSignOrderFromUrl('?q=myname&sign-order=old', storage);
    expect(oldSignOrderRequested(storage)).toBe(true);
  });

  it('stays selected after navigating to a URL without the parameter', () => {
    const storage = memoryStorage();
    captureSignOrderFromUrl('?sign-order=old', storage);
    captureSignOrderFromUrl('', storage);
    expect(oldSignOrderRequested(storage)).toBe(true);
  });

  it('?sign-order=new switches the tab back to the fix', () => {
    const storage = memoryStorage();
    storage.setItem(SIGN_ORDER_SESSION_KEY, 'old');
    captureSignOrderFromUrl('?sign-order=new', storage);
    expect(oldSignOrderRequested(storage)).toBe(false);
  });

  it('ignores any other value', () => {
    const storage = memoryStorage();
    captureSignOrderFromUrl('?sign-order=legacy', storage);
    expect(oldSignOrderRequested(storage)).toBe(false);
  });

  it('never throws without storage', () => {
    expect(() => captureSignOrderFromUrl('?sign-order=old', undefined)).not.toThrow();
    expect(oldSignOrderRequested(undefined)).toBe(false);
  });
});
