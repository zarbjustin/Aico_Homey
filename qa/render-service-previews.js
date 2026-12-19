'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

// Match the Overview preview's 1024 px canvas, card silhouette and palette.
// Represent the two service rows with rounded rectangles only.
const themes = {
  light: { card: '#fcfdfe', heading: '#50707a', detail: '#c2d1d4', line: '#ecf2f3', count: '#be7130' },
  dark: { card: '#272e32', heading: '#a0bbc3', detail: '#5a7079', line: '#37464c', count: '#f2ac69' },
};

function draw(theme) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const context = canvas.getContext('2d');
  function box(x, y, width, height, radius, colour) {
    context.fillStyle = colour;
    context.beginPath();
    context.roundRect(x, y, width, height, radius);
    context.fill();
  }
  box(89, 276, 846, 480, 96, '#131a2028');
  box(89, 257, 846, 480, 96, theme.card);
  box(159, 494, 706, 6, 3, theme.line);
  for (const [y, titleWidth, detailWidth] of [[386, 370, 472], [608, 201, 406]]) {
    box(159, y - 45, titleWidth, 38, 19, theme.heading);
    box(159, y + 22, detailWidth, 23, 12, theme.detail);
    box(789, y - 43, 76, 86, 25, theme.count);
  }
  return canvas.toDataURL().split(',')[1];
}

async function render() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [name, theme] of Object.entries(themes)) {
      const data = await page.evaluate(draw, theme);
      await fs.writeFile(path.join(__dirname, '../widgets/service/preview-' + name + '.png'), data, 'base64');
    }
  } finally {
    await browser.close();
  }
}

render().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
