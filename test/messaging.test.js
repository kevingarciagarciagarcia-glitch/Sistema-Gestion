import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanMessageBody, displayName, formatMessageTime, MAX_MESSAGE_LENGTH, orderedPair, parseId, previewText
} from '../src/messaging.js';

test('message bodies are trimmed and keep inner line breaks', () => {
  assert.deepEqual(cleanMessageBody('  Hola\r\nmundo  '), { body: 'Hola\nmundo' });
});

test('empty or too long messages are rejected', () => {
  assert.ok(cleanMessageBody('   \n ').error);
  assert.ok(cleanMessageBody(undefined).error);
  assert.ok(cleanMessageBody('a'.repeat(MAX_MESSAGE_LENGTH + 1)).error);
  assert.equal(cleanMessageBody('a'.repeat(MAX_MESSAGE_LENGTH)).body.length, MAX_MESSAGE_LENGTH);
});

test('a conversation pair always stores the lower user id first', () => {
  assert.deepEqual(orderedPair(7, 3), [3, 7]);
  assert.deepEqual(orderedPair('3', '7'), [3, 7]);
  assert.equal(orderedPair(4, 4), null);
  assert.equal(orderedPair(0, 2), null);
  assert.equal(orderedPair('x', 2), null);
});

test('ids from the URL must be positive integers', () => {
  assert.equal(parseId('12'), 12);
  assert.equal(parseId('-1'), null);
  assert.equal(parseId('1.5'), null);
  assert.equal(parseId(''), null);
});

test('message times are shown in Ecuador time', () => {
  const now = new Date('2026-12-14T21:00:00Z'); // 16:00 en Guayaquil
  assert.equal(formatMessageTime('2026-12-14T19:05:00Z', now), '14:05');
  // 02:30 UTC del 14 todavía es el 13 en Ecuador.
  assert.equal(formatMessageTime('2026-12-14T02:30:00Z', now), '13/12 21:30');
  assert.equal(formatMessageTime('2025-03-02T15:00:00Z', now), '02/03/2025 10:00');
  assert.equal(formatMessageTime('no es fecha', now), '');
});

test('previews collapse whitespace and are cut with an ellipsis', () => {
  assert.equal(previewText('Hola\n\n  qué tal'), 'Hola qué tal');
  assert.equal(previewText('abcdefghij', 5), 'abcd…');
});

test('the display name falls back to the username', () => {
  assert.equal(displayName({ full_name: 'María', username: 'maria' }), 'María');
  assert.equal(displayName({ full_name: '  ', username: 'maria' }), 'maria');
});
