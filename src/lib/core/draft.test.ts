import { describe, expect, it } from 'vitest';
import { remainingDraft, stillMentions } from './draft';

describe('remainingDraft', () => {
  it('empties the box when nothing was added', () => expect(remainingDraft('hello', 'hello')).toBe(''));
  it('keeps what was typed while sending', () => expect(remainingDraft('hello\nnext', 'hello')).toBe('next'));
  it('leaves an edited box alone', () => expect(remainingDraft('something else', 'hello')).toBe('something else'));
});

describe('stillMentions', () => {
  it('finds a mention kept in the text, with or without punctuation after it', () => {
    expect(stillMentions('@Alice second', 'Alice')).toBe(true);
    expect(stillMentions('hi @A. (Lee), ok', 'A. (Lee)')).toBe(true);
  });
  it('is not fooled by a removed mention or a longer name', () => {
    expect(stillMentions('second', 'Alice')).toBe(false);
    expect(stillMentions('@Alicia', 'Ali')).toBe(false);
  });
});
