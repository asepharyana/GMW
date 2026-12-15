import { expect, test } from 'vitest';
import { contentText, isUnreadable, readableList, readableText } from '../resources/js/lib/readable';

test('ciphertext and the unreadable sentinel are never shown as text', () => {
    const ciphertext = 'enc:v1:5QhG+47ge23A/cmW+M8kx83W53c1vsaHLVrJRXtSNxNk/3nTBi3J0u3mymSaeqTNsoybzZ8';
    expect(isUnreadable(ciphertext)).toBe(true);
    expect(isUnreadable('[encrypted]')).toBe(true);
    expect(readableText(ciphertext)).toBeNull();
    expect(readableText('[encrypted]')).toBeNull();
    expect(readableText('  Promosi phishing.  ')).toBe('Promosi phishing.');
    expect(readableText('')).toBeNull();
    expect(readableText(null)).toBeNull();
});

test('content text distinguishes encrypted, empty and readable values', () => {
    expect(contentText('enc:v1:abc', 'empty', 'encrypted')).toBe('encrypted');
    expect(contentText('[encrypted]', 'empty', 'encrypted')).toBe('encrypted');
    expect(contentText('', 'empty', 'encrypted')).toBe('empty');
    expect(contentText(null, 'empty', 'encrypted')).toBe('empty');
    expect(contentText(' hello ', 'empty', 'encrypted')).toBe('hello');
});

test('readableList drops ciphertext entries and keeps readable ones', () => {
    expect(readableList(['claim a free prize', 'enc:v1:abc', '[encrypted]', '  '])).toEqual(['claim a free prize']);
    expect(readableList(null)).toEqual([]);
});
