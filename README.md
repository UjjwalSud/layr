# Layr

A small Chrome extension for checking the HTML and CSS of anything on a page, without opening DevTools.

I built it because I kept pressing F12 just to answer simple questions: what color is this, why is this padding 16px, which rule is actually winning. Layr answers those in a side panel, and I can keep my eyes on the page.

## What it looks like

Hover over anything and Layr outlines it, with a little label showing the tag, classes, size and text. Click the blue icon (or the element itself) to inspect it.

![Hovering a button shows an outline and a label with its tag, classes and size](docs/screenshots/hover.png)

The side panel shows the element and every CSS rule that touches it, in source order. Rules that lose are crossed out, so you can see straight away why something isn't taking effect. Here, the `.btn` styles from `@layer components` lose to `.btn-primary`. Variables like `var(--brand)` show the color they resolve to, and when you're on a dev server the file name (`app.css`) is the real source file, not "inline style".

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/panel-css.png" alt="Side panel showing the selected button and its CSS rules, with overridden declarations crossed out"></td>
    <td width="50%" valign="top"><img src="docs/screenshots/panel-layout.png" alt="Box model view in the light theme, showing margin, border, padding and content size"><br><br>Layout shows the margin, border, padding and content size as a box, like DevTools does. There's a light theme too; the sun/moon button switches it.</td>
  </tr>
</table>

## What you can do with it

- Hover to highlight, click to inspect.
- See the HTML, classes, attributes and text of the element.
- See every CSS rule for it, which ones apply and which are overridden. This works with cascade layers, so Tailwind v4 works too.
- See what a `var(--something)` actually resolves to, with a color swatch.
- Look at hover/focus styles, `::before`/`::after`, images and icons.
- For links, see where they go, with a button to open or copy the URL.
- For icons and SVGs, copy or download them straight from the top of the panel.
- Search CSS properties, and copy any rule, the HTML, or everything at once.
- Freeze a tooltip or dropdown with **Alt+Shift+F** so you can inspect it after the mouse leaves.

## Install

You need Chrome 116+ and Node 22.12+.

```sh
npm install
npm run build
```

Then in Chrome:

1. Go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `dist` folder.
3. Pin Layr so the icon stays in the toolbar.

## Using it

1. Open a website and click the Layr icon. The side panel opens and inspection turns on.
2. Hover over something and click it.
3. Read what you need in the panel.

While inspection is on, clicks on the page select elements instead of pressing buttons or following links. Turn it **OFF** in the panel (or close the panel) to use the page normally. Your last inspection stays in the panel until you clear it or select something else.

For tooltips and menus that vanish when you move the mouse, hover them and press **Alt+Shift+F**, then pick them from the list in the panel. **Esc** unfreezes. If the shortcut clashes with something, change it at `chrome://extensions/shortcuts`.

### On a local dev server

Layr is set up for working on your own site at `localhost` or `127.0.0.1`:

- When the page reloads, inspection comes back on by itself and re-selects the element you were looking at. On other sites you have to click the icon again after a reload.
- If hot reload swaps out the element you selected, Layr picks up the new one.
- CSS from Vite (and anything with a source map) shows its real file name.

## Working on Layr

```sh
npm run dev        # rebuilds dist/ as you edit
npm run typecheck
npm test           # needs: npx playwright install chromium
```

After a rebuild, click **Reload** on Layr in `chrome://extensions`, then refresh the page you're inspecting.

## Privacy

Everything stays in your browser. There's no account, server or analytics. Copying only puts text on your clipboard.

Passwords, form values, tokens and other likely-secret values are hidden before they reach the panel. That's a best guess, so check copied output before you share it. Inspection data is kept only for the browser session and is gone when you close the tab or restart Chrome.

## Things it can't do

- Look inside iframes or closed shadow roots.
- Read CSS from other domains when the browser blocks it. Those stylesheets are listed as unreadable, and the final values still show under Computed.
- Show source line numbers. Chrome doesn't expose them to extensions.
- Edit styles. It's read-only, for now.
- Run on `chrome://` pages, the Chrome Web Store or the PDF viewer. For local files, turn on **Allow access to file URLs** for Layr.

Sometimes Layr can't be sure which rule wins, for example with `:is()` or `:where()` selectors, `@import`, container queries or running animations. Then it marks those lines **unknown** instead of guessing.

## Built with

React, TypeScript, Vite, Tailwind CSS and Lucide icons, on Chrome Manifest V3.
