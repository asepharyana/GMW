import { expect, test } from 'vitest';
import { compareMessagesNewestFirst, compareVerdictsNewestFirst, upsertSorted } from '../resources/js/lib/feed-merge';
import { messageMatchesFilters } from '../resources/js/lib/message-cards';

interface Row {
    id: string;
    created_at: number;
}

const keyOf = (row: Row) => row.id;
const compare = (a: Row, b: Row) => compareMessagesNewestFirst(a, b);

test('upsertSorted replaces an existing row without moving it', () => {
    const rows: Row[] = [
        { id: 'b', created_at: 200 },
        { id: 'a', created_at: 100 },
    ];
    const next = upsertSorted(rows, { id: 'a', created_at: 100 }, keyOf, compare);
    expect(next.map((row) => row.id)).toEqual(['b', 'a']);
});

test('upsertSorted inserts a new row at its sorted position', () => {
    const rows: Row[] = [
        { id: 'c', created_at: 300 },
        { id: 'a', created_at: 100 },
    ];
    const next = upsertSorted(rows, { id: 'b', created_at: 200 }, keyOf, compare);
    expect(next.map((row) => row.id)).toEqual(['c', 'b', 'a']);
    expect(rows.map((row) => row.id)).toEqual(['c', 'a']);
});

test('upsertSorted breaks equal timestamps by id descending', () => {
    const rows: Row[] = [{ id: '10', created_at: 100 }];
    const next = upsertSorted(rows, { id: '20', created_at: 100 }, keyOf, compare);
    expect(next.map((row) => row.id)).toEqual(['20', '10']);
});

test('compareVerdictsNewestFirst orders by verdict time then message id', () => {
    const rows = [
        { message_id: 'a', created_at: 100 },
        { message_id: 'c', created_at: 200 },
        { message_id: 'b', created_at: 200 },
    ];
    expect([...rows].sort(compareVerdictsNewestFirst).map((row) => row.message_id)).toEqual(['c', 'b', 'a']);
});

test('messageMatchesFilters checks channel and decrypted body', () => {
    const card = { channel_id: 'ch1', content: 'Promo JUDI online', edited_content: null };
    expect(messageMatchesFilters(card, { channel: '', search: '' })).toBe(true);
    expect(messageMatchesFilters(card, { channel: 'ch2', search: '' })).toBe(false);
    expect(messageMatchesFilters(card, { channel: 'ch1', search: 'judi' })).toBe(true);
    expect(messageMatchesFilters(card, { channel: 'ch1', search: 'judi online' })).toBe(true);
    expect(messageMatchesFilters(card, { channel: 'ch1', search: 'nope' })).toBe(false);
    expect(
        messageMatchesFilters(
            { channel_id: 'ch1', content: 'old text', edited_content: 'new text' },
            { channel: '', search: 'new' },
        ),
    ).toBe(true);
});
