'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { flow } = require('../app.json');
const source = require('../drivers/homelink-device/driver.flow.compose.json');

test('plain and formatted Flow titles omit the brand in every language', () => {
  for (const cards of Object.values(flow)) {
    for (const card of cards) {
      assert.ok(card.title.en.trim(), card.id);
      for (const title of [card.title, card.titleFormatted]) {
        for (const text of Object.values(title || {})) {
          assert.doesNotMatch(text, /aico|home\s*link/i, card.id);
        }
      }
    }
  }
  for (const [kind, cards] of Object.entries(source)) {
    for (const card of cards) {
      const generated = flow[kind].find(({ id }) => id === card.id);
      assert.deepEqual(generated.title, card.title);
      assert.deepEqual(generated.titleFormatted, card.titleFormatted);
    }
  }
});

test('maintenance and date conditions read correctly in both directions', () => {
  const expected = {
    homelink_maintenance_active: ['There are active maintenance alerts', 'There are no active maintenance alerts'],
    homelink_maintenance_data_available: ['Maintenance data is available', "Maintenance data isn't available"],
    homelink_replacement_due: ['Replacement is due within 30 days', "Replacement isn't due within 30 days"],
    homelink_test_reminder: ['The last test was at least 30 days ago', "The last test wasn't at least 30 days ago"],
  };
  for (const [id, variants] of Object.entries(expected)) {
    const card = flow.conditions.find((item) => item.id === id);
    const title = (card.titleFormatted ?? card.title).en.replace('[[days]]', '30');
    assert.deepEqual(['$1', '$2'].map((direction) => title.replace(/!\{\{([^|]+)\|([^}]+)\}\}/, direction)), variants, id);
  }
});
