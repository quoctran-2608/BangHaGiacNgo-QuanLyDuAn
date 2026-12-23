import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveInitialRouteFromSearch } from './deepLink.js';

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
