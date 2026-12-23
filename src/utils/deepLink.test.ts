import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveInitialRouteFromSearch,
  resolveInitialTaskIdFromSearch,
} from './deepLink.js';

test('Deep link resolver accepts /?view=calendar and preserves query compatibility', () => {
  assert.equal(resolveInitialRouteFromSearch('?view=calendar'), 'calendar');
  assert.equal(resolveInitialRouteFromSearch('?view=Calendar'), 'calendar');
  assert.equal(
    resolveInitialRouteFromSearch('?utm_source=telegram&view=calendar&ref=lunar'),
    'calendar'
  );
});

test('Deep link resolver strictly rejects privileged or unknown views and falls back to overview', () => {
  assert.equal(resolveInitialRouteFromSearch(''), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view='), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view=admin-settings'), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view=categories'), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view=members'), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view=tasks'), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view=javascript:alert(1)'), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?view=__proto__'), 'overview');
  assert.equal(resolveInitialRouteFromSearch('?other=calendar'), 'overview');
});

test('Task deep link resolver accepts valid task IDs and rejects unsafe inputs', () => {
  assert.equal(resolveInitialTaskIdFromSearch('?task=task_001'), 'task_001');
  assert.equal(
    resolveInitialTaskIdFromSearch('?utm_source=telegram&task=b2-task_42&foo=bar'),
    'b2-task_42'
  );
  assert.equal(resolveInitialTaskIdFromSearch(''), null);
  assert.equal(resolveInitialTaskIdFromSearch('?task='), null);
  assert.equal(resolveInitialTaskIdFromSearch('?task=../etc/passwd'), null);
  assert.equal(resolveInitialTaskIdFromSearch('?task=<script>alert(1)</script>'), null);
  assert.equal(resolveInitialTaskIdFromSearch('?task=has%20space'), null);
  assert.equal(resolveInitialTaskIdFromSearch(`?task=${'a'.repeat(129)}`), null);
});

