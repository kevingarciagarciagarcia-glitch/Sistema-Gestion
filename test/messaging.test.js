import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanGroupName, cleanMessageBody, directKey, displayName, formatMessageTime, MAX_GROUP_NAME_LENGTH, MAX_MESSAGE_LENGTH,
  parseId, parseMemberIds, previewText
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

test('a direct conversation key always puts the lower user id first', () => {
  assert.equal(directKey(7, 3), '3:7');
  assert.equal(directKey('3', '7'), '3:7');
  assert.equal(directKey(4, 4), null);
  assert.equal(directKey(0, 2), null);
  assert.equal(directKey('x', 2), null);
});

test('group names are required, trimmed and limited in length', () => {
  assert.deepEqual(cleanGroupName('  Planta   turno día '), { name: 'Planta turno día' });
  assert.ok(cleanGroupName('   ').error);
  assert.ok(cleanGroupName('a'.repeat(MAX_GROUP_NAME_LENGTH + 1)).error);
});

test('group members come without duplicates and without the creator', () => {
  assert.deepEqual(parseMemberIds(['2', '5', '2', '1', 'x', '0'], 1), [2, 5]);
  assert.deepEqual(parseMemberIds('4', 1), [4]);
  assert.deepEqual(parseMemberIds(undefined, 1), []);
  assert.deepEqual(parseMemberIds('', 1), []);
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
