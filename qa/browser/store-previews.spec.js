'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { widgets } = require('../../app.json');

for (const widget of Object.keys(widgets)) {
  for (const theme of ['light', 'dark']) {
    test(widget + ' ' + theme + ' preview has a visible card and transparent margins', async ({ page }) => {
      const file = path.join(__dirname, '../../widgets', widget, 'preview-' + theme + '.png');
      const result = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const { width, height } = image;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const { data: pixels } = ctx.getImageData(0, 0, width, height);
        let margin = 0;
        let opaque = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const alpha = pixels[(y * width + x) * 4 + 3];
            if (alpha === 255) opaque++;
            if (alpha && (x < 24 || y < 24 || x >= width - 24 || y >= height - 24)) margin++;
          }
        }
        return { width, height, margin, opaque };
      }, fs.readFileSync(file).toString('base64'));
      expect(result).toMatchObject({ width: 1024, height: 1024, margin: 0 });
      expect(result.opaque).toBeGreaterThan(1024 * 1024 / 10);
    });
  }
}
