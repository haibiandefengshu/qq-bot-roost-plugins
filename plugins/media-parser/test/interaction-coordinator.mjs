import test from 'node:test';
import assert from 'node:assert/strict';
import { createBiliSendCoordinator } from '../bili-interaction-integration.js';

test('shared send windows alternate DM and interaction despite repeated DM triggers', async () => {
  let remaining = 1;
  const sent = [];
  const coordinator = createBiliSendCoordinator({
    isActive: () => true, dmEnabled: () => true, interactionEnabled: () => true,
    interactionCategories: () => ['reply'],
    dmPump: async ({ maxCalls, guard }) => {
      assert.equal(maxCalls, 1);
      assert.equal(guard(), true);
      if (!remaining) return { attempted: 0 };
      remaining -= 1; sent.push('dm'); return { attempted: 1 };
    },
    interactionPump: async ({ enabledCategories, guard }) => {
      assert.deepEqual(enabledCategories, ['reply']);
      assert.equal(guard(), true);
      if (!remaining) return { attempted: 0 };
      remaining -= 1; sent.push('interaction'); return { attempted: 1 };
    },
  });
  for (let window = 0; window < 4; window += 1) {
    remaining = 1;
    await Promise.all([coordinator.pump('dm'), coordinator.pump('dm')]);
  }
  assert.deepEqual(sent, ['dm', 'interaction', 'dm', 'interaction']);
  await coordinator.flush();
});

test('a DM delivery error leaves the interaction opportunity available and disabled sources stay stopped', async () => {
  const calls = [];
  let active = true;
  let interactionEnabled = true;
  const coordinator = createBiliSendCoordinator({
    isActive: () => active, dmEnabled: () => true,
    interactionEnabled: () => interactionEnabled, interactionCategories: () => ['like'],
    dmPump: async () => { calls.push('dm'); throw new Error('synthetic ledger failure'); },
    interactionPump: async () => { calls.push('interaction'); return { sent: 1 }; },
  });
  await coordinator.pump('dm');
  assert.deepEqual(calls, ['dm', 'interaction']);
  interactionEnabled = false;
  await coordinator.pump('dm');
  assert.deepEqual(calls, ['dm', 'interaction', 'dm']);
  active = false;
  await coordinator.pump('interaction');
  assert.equal(calls.length, 3);
});

test('source credential guard is rechecked after waiting for the other source', async () => {
  let current = true;
  let interactionCalls = 0;
  const coordinator = createBiliSendCoordinator({
    isActive: () => true, dmEnabled: () => true, interactionEnabled: () => true,
    interactionCategories: () => ['follow'],
    dmPump: async () => { current = false; return { attempted: 1 }; },
    interactionPump: async () => { interactionCalls += 1; return { attempted: 1 }; },
  });
  await coordinator.pump('interaction', { guard: () => current });
  assert.equal(interactionCalls, 0);
});

test('when interaction is disabled the old DM worker keeps its original call allowance', async () => {
  let allowance;
  const coordinator = createBiliSendCoordinator({
    isActive: () => true, dmEnabled: () => true, interactionEnabled: () => false,
    interactionCategories: () => [],
    dmPump: async ({ maxCalls }) => { allowance = maxCalls; return { attempted: 2 }; },
    interactionPump: async () => { throw new Error('disabled source was dispatched'); },
  });
  await coordinator.pump('dm');
  assert.equal(allowance, Infinity);
});
