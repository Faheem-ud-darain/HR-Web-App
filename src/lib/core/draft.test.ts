import { describe, expect, it } from 'vitest';
import { remainingDraft } from './draft';

describe('remainingDraft', () => {
  it('empties the box when nothing was added', () => expect(remainingDraft('hello', 'hello')).toBe(''));
  it('keeps what was typed while sending', () => expect(remainingDraft('hello\nnext', 'hello')).toBe('next'));
  it('leaves an edited box alone', () => expect(remainingDraft('something else', 'hello')).toBe('something else'));
});
