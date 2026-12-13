'use strict';

const { deviceId, propertyReferenceFromLink } = require('./identity');

function collectDeviceAlerts(rows, reference, categories, validate = () => {}) {
  const events = new Map();
  const deviceCategories = new Map();

  for (const row of rows) {
    if (typeof row?.category !== 'string' || !row.category.trim()) {
      throw new Error('HomeLINK returned an invalid alert.');
    }
    if (row.type === 'PROPERTY' || row.type === 'INSIGHT') continue;
    if (row.type === 'DEVICE' && typeof row.id === 'string' && row.id.trim()) {
      const previous = deviceCategories.get(row.id);
      if (previous && previous !== row.category && (categories.has(previous) || categories.has(row.category))) {
        throw new Error('HomeLINK returned conflicting alerts with the same identifier.');
      }
      deviceCategories.set(row.id, row.category);
    }
    if (!categories.has(row.category)) {
      if (categories.has(row.category.trim().toUpperCase())) throw new Error('HomeLINK returned an ambiguous alert category.');
      continue;
    }

    const device = deviceId(row.serialNumber);
    const deviceLink = typeof row._rel?.device === 'string' && /^device\/(.+)$/.exec(row._rel.device);
    if (row.type !== 'DEVICE' || !['ACTIVE', 'RESOLVED'].includes(row.status) || !device ||
      device !== deviceId(deviceLink?.[1]) || row.propertyReference !== reference ||
      propertyReferenceFromLink(row._rel?.property) !== reference ||
      typeof row.id !== 'string' || !row.id || row.id !== row.id.trim() ||
      typeof row.eventType !== 'string' || !row.eventType.trim()) {
      throw new Error('HomeLINK returned an alert with ambiguous state or identity.');
    }

    validate(row);
    const existing = events.get(row.id);
    if (existing && (existing.device !== device || existing.category !== row.category ||
      existing.eventType !== row.eventType || existing.status !== row.status)) {
      throw new Error('HomeLINK returned conflicting alerts with the same identifier.');
    }
    events.set(row.id, { device, category: row.category, eventType: row.eventType, status: row.status });
  }

  return events;
}

module.exports = { collectDeviceAlerts };
