/* Dashboard greeting escaping regression tests.
 *
 * A learner profile name is attacker-influenced text kept in localStorage.
 * The greeting is inserted into the dashboard with innerHTML, so it must be
 * HTML-escaped at every site. Before this was fixed, a name containing an
 * <img onerror=...> tag was parsed as a real element and its handler ran. */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { stubBrowser } from './helpers.mjs';

stubBrowser();

const ROOT = new URL('../../js/', import.meta.url);
const { App } = await import(new URL('core.js', ROOT).href);
const { viewDashboard } = await import(new URL('dashboard.js', ROOT).href);

App.el = { innerHTML: '' };

const PAYLOAD = '<img src=x onerror=window.__xss=1>';

describe('dashboard greeting', () => {
  test('escapes a script-shaped learner name instead of emitting a tag', () => {
    localStorage.setItem(
      'physix-user',
      JSON.stringify({ name: PAYLOAD, class: 'Class 11', since: Date.now() })
    );
    viewDashboard();
    const html = App.el.innerHTML;
    assert.ok(!html.includes('<img'), 'the raw <img> tag must not appear in the dashboard');
    assert.ok(html.includes('&lt;img'), 'the name must be HTML-escaped in the greeting');
    assert.ok(
      html.includes('&lt;img src=x onerror=window.__xss=1&gt;'),
      'the greeting must contain the escaped payload'
    );
  });
});
