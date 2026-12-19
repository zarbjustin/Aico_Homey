# Homey Store artwork

The two SVGs here are retired illustration sources from the first submission. Do not export them for another review. The app icon and paired device icons are separate assets.

The listing uses [Aico’s hallway photo](https://www.aico.co.uk/homeowner/wp-content/uploads/2022/04/aico_lifestyle_0075_r-2500x1668.jpg). Crop the 2500 × 1668 original to 1440 × 1008 starting at x = 417, y = 52. This keeps the alarm above the installer in view at the smallest size.

The driver uses the [Ei3030 front view](https://www.aico.co.uk/wp-content/uploads/2020/08/EI3030_MAIN.jpg) from [Aico’s product gallery](https://www.aico.co.uk/product/ei3030-multi-sensor-fire-and-carbon-monoxide-alarm/). Use the full 4000 × 4000 square, including the white space around the rim.

Export each size directly from the original in sRGB with Lanczos resampling. Remove embedded metadata. Keep the originals and any permission records outside the repository. The photographs remain subject to [Aico’s copyright notice](https://www.aico.co.uk/copyright-notice/).

| Subject | Directory | Small | Large | XLarge |
| --- | --- | --- | --- | --- |
| Installer fitting a ceiling alarm in a hallway | `assets/images` | 250 × 175 | 500 × 350 | 1000 × 700 |
| Ei3030 on white | `drivers/homelink-device/assets/images` | 75 × 75 | 500 × 500 | 1000 × 1000 |

Use `small.png`, `large.png` and `xlarge.png`. Check the small images at native size and inspect all six exports for clarity and privacy. Follow [Homey's image rules](https://apps.developer.homey.app/app-store/guidelines#id-1-4-images).

## Widget previews

Run `node qa/render-service-previews.js` with the project's Playwright Chromium installed to redraw the Service preview pair. Review both widgets in light and dark themes. Keep the background transparent outside the card, with simple shapes and no text or digits. The real widget interface keeps its labels and values.

## Before submission

Run the [offline checks](../development.md#offline-acceptance) and `npm run check:submission` immediately after building the app. The extra check rejects known illustration files. A changed hash cannot prove that an image is a photograph or that it has been cleared for publication. Record that review separately.
