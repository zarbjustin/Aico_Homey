'use strict';

function onHomeyReady(Homey) {
  const reporting = document.getElementById('reporting');
  const coverage = document.getElementById('coverage');
  const maintenance = document.getElementById('maintenance');
  const checked = document.getElementById('checked');
  const status = document.getElementById('status');
  let generation = 0;

  function render(overview) {
    reporting.textContent = overview.paired ? overview.reporting + '/' + overview.paired : '—';
    coverage.textContent = overview.paired ? 'devices with recent data' : 'No paired devices';
    maintenance.textContent = overview.maintenanceReports ?? '—';
    maintenance.dataset.tone = overview.maintenanceReports > 0 ? 'attention' : 'neutral';
    checked.textContent = overview.maintenanceChecked ? 'active · ' + overview.maintenanceChecked + '/' + overview.paired + ' checked' : 'Reports unavailable';
    if (overview.oldestInventoryAt === null) {
      status.textContent = overview.paired ? 'Waiting for a recent HomeLINK update' : 'Pair a HomeLINK device to see data';
      return;
    }
    const minutes = Math.max(0, Math.floor((Date.now() - overview.oldestInventoryAt) / 60_000));
    status.textContent = minutes < 1 ? 'Oldest cloud sync under a minute ago'
      : 'Oldest cloud sync ' + minutes + (minutes === 1 ? ' minute ago' : ' minutes ago');
  }

  async function refresh() {
    const request = ++generation;
    let timeout;
    try {
      const deadline = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Widget refresh timed out')), 15_000);
      });
      const result = await Promise.race([Homey.api('GET', '/', {}), deadline]);
      if (request === generation) render(result);
    } catch {
      if (request !== generation) return;
      reporting.textContent = '—';
      coverage.textContent = 'Data unavailable';
      maintenance.textContent = '—';
      maintenance.dataset.tone = 'neutral';
      checked.textContent = 'Reports unavailable';
      status.textContent = 'Homey could not load the overview';
    } finally {
      clearTimeout(timeout);
    }
  }

  Homey.ready();
  refresh();
  let timer = setInterval(refresh, 60_000);
  window.addEventListener('pagehide', () => {
    generation += 1;
    clearInterval(timer);
    timer = undefined;
  });
  window.addEventListener('pageshow', () => {
    if (timer !== undefined) return;
    refresh();
    timer = setInterval(refresh, 60_000);
  });
}
