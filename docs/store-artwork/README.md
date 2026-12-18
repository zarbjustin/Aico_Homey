# Homey Store artwork

The two SVGs here are retired illustration sources from the first submission. Do not export them for another review. The app icon and paired device icons are separate assets.

Use two different, genuine photographs cleared for distribution in the public repository, app package and Homey App Store. Keep original files and permission records outside the repository. Remove identifying details, camera metadata and location data from all exports.

| Subject | Directory | Small | Large | XLarge |
| --- | --- | --- | --- | --- |
| Installed alarm in a bright hallway or landing | `assets/images` | 250 × 175 | 500 × 350 | 1000 × 700 |
| Supported alarm, complete rim visible on white | `drivers/homelink-device/assets/images` | 75 × 75 | 500 × 500 | 1000 × 1000 |

Use `small.png`, `large.png` and `xlarge.png`. Check the small images at native size and inspect all six exports for clarity and privacy. Follow [Homey's image rules](https://apps.developer.homey.app/app-store/guidelines#id-1-4-images).

## Widget previews

Run `node qa/render-service-previews.js` with the project's Playwright Chromium installed to redraw the Service preview pair. Review both widgets in light and dark themes. Keep the background transparent outside the card, with simple shapes and no text or digits. The real widget interface keeps its labels and values.

## Before submission

Run the [offline checks](../development.md#offline-acceptance) and `npm run check:submission` immediately after building the app. The extra check rejects known illustration files. A changed hash cannot prove that an image is a photograph or that it has been cleared for publication. Record that review separately.
