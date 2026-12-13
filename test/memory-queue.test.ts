import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryQueue } from '../src/launcher/app/memory-queue.ts';

test('keeps order, notifies subscribers and refuses messages over its limit', () => {
  const queue = new MemoryQueue('info', 2);
  const seen: string[] = [];
  const stop = queue.onEnqueue((msg) => seen.push(`+${msg.message}`));
  queue.onDequeue((msg) => seen.push(`-${msg.message}`));
  assert.equal(queue.enqueue(new Error('a')), true);
  stop();
  assert.equal(queue.enqueue(new Error('b')), true);
  assert.equal(queue.dequeue()?.message, 'a');
  assert.equal(queue.enqueue(new Error('c')), false);
  assert.equal(queue.dequeue()?.message, 'b');
  assert.equal(queue.dequeue(), undefined);
  assert.deepEqual(seen, ['+a', '-a', '-b']);
});
