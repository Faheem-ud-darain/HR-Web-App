import { describe, expect, it, vi } from 'vitest';
import { escapeLayer } from './useEscapeToClose';

const press = () => {
  const e = { key: 'Escape', defaultPrevented: false, preventDefault() { e.defaultPrevented = true; } };
  return e;
};

describe('Escape with layers open', () => {
  it('closes only the last one opened, even when the lower one is asked after the top has gone', () => {
    const closeProfile = vi.fn();
    const profile = escapeLayer(closeProfile);
    const closeConfirm = vi.fn(() => confirm.remove());
    const confirm = escapeLayer(closeConfirm);
    const e = press();
    confirm.onKey(e);
    profile.onKey(e);
    expect([closeConfirm.mock.calls.length, closeProfile.mock.calls.length]).toEqual([1, 0]);
    profile.onKey(press());
    expect(closeProfile).toHaveBeenCalledTimes(1);
    profile.remove();
  });
  it('leaves a press another handler already used', () => {
    const close = vi.fn();
    const layer = escapeLayer(close);
    const e = press();
    e.preventDefault();
    layer.onKey(e);
    expect(close).not.toHaveBeenCalled();
    layer.remove();
  });
});
