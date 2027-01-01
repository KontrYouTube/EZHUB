import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('the entire club shell uses the same local Verdana text family including clock and telemetry', () => {
  const css = readFileSync(new URL('../theme/tokens.css', import.meta.url), 'utf8');
  for (const token of ['--font', '--font-display', '--font-mono', '--font-dot']) {
    assert.match(css, new RegExp(`${token}:\\s*Verdana, Geneva, Arial, sans-serif\\s*!important;`));
  }
});

test('admin panel maps every typography utility to Verdana', () => {
  const css = readFileSync(new URL('../../../admin/tailwind.config.ts', import.meta.url), 'utf8');
  for (const slot of ['sans','display','mono','dot']) {
    assert.match(css, new RegExp(`${slot}:\\s*\\['Verdana', 'Geneva', 'Arial', 'sans-serif'\\]`));
  }
});
