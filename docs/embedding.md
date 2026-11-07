# Embedding Guide

> **Self-Hosting Required**: Deploy your own instance first ([`docs/deployment.md`](deployment.md)) and replace `https://widget.example` in the examples below with your own configured `PUBLIC_BASE_URL` (for example `https://your-widget.vercel.app`). Or open `/` on your deployment (`images/configurator-preview.png`) to generate copy-ready snippets automatically.

Use the web configurator at `/` to generate snippets with deterministic query ordering (`user`, `count`, `theme`, `width`) from the configured `PUBLIC_BASE_URL`. Visual examples of the `dark`, `light`, and compact `320px` variants are available in [`README.md`](../README.md#widget-preview--variants) and `docs/images/`.

## 1. GitHub Profile `README.md`

GitHub profile READMEs strip `<script>`, `<iframe>` and inline `<style>` tags during markup sanitisation and serve external images through GitHub's Camo proxy (`camo.githubusercontent.com`). Use a linked SVG or PNG snapshot:

### Linked SVG (recommended for sharp scaling)

```markdown
[![Last.fm activity for demo: current track and up to 10 completed scrobbles](https://widget.example/widget.svg?user=demo&count=10&theme=dark&width=600)](https://www.last.fm/user/demo)
```

### Linked PNG (2x raster snapshot)

```markdown
[![Last.fm activity for demo: current track and up to 10 completed scrobbles](https://widget.example/widget.png?user=demo&count=10&theme=dark&width=600)](https://www.last.fm/user/demo)
```

- **Snapshot behaviour**: GitHub Camo and browsers may cache an image snapshot beyond its 30-second origin freshness window. Every image includes an explicit `UTC` observation timestamp and `Data from Last.fm` attribution so readers can see when the snapshot was captured.
- **No auto-refresh inside Markdown**: Static images on GitHub cannot self-refresh without a page reload and cache revalidation.

## 2. AniList Profile (`About` Section)

> **Verification status**: **AniList Markdown image with PNG (`anilist-markdown-png`) is verified** on `https://anilist.co/user/jusuchin85/` (`2026-11-06`). The remaining three AniList image candidates (`anilist-native-png`, `anilist-native-svg`, `anilist-markdown-svg`) remain **unverified (experimental)**.

The configurator outputs the verified Markdown PNG snippet along with three experimental image candidates and a non-image fallback link:

1. **AniList native `img(...)` with PNG (experimental)**:

   ```text
   [img(https://widget.example/widget.png?user=demo&count=10&theme=dark&width=600)](https://www.last.fm/user/demo)
   ```

2. **AniList Markdown image with PNG (verified)**:

   ```markdown
   [![Last.fm activity for demo: current track and up to 10 completed scrobbles](https://widget.example/widget.png?user=demo&count=10&theme=dark&width=600)](https://www.last.fm/user/demo)
   ```

   > **Layout tip**: At `count=10`, AniList's default `.about .content-wrap` `max-height` before hover/expansion can clip the bottom few pixels of the `Data from Last.fm` footer. Use `count=8` or `count=9` if you want the full footer visible before expanding the About box.

3. **AniList native `img(...)` with SVG (experimental)**:

   ```text
   [img(https://widget.example/widget.svg?user=demo&count=10&theme=dark&width=600)](https://www.last.fm/user/demo)
   ```

4. **AniList Markdown image with SVG (experimental)**:

   ```markdown
   [![Last.fm activity for demo: current track and up to 10 completed scrobbles](https://widget.example/widget.svg?user=demo&count=10&theme=dark&width=600)](https://www.last.fm/user/demo)
   ```

5. **AniList standalone link (not an image)**:

   ```markdown
   [View demo's Last.fm activity](https://widget.example/embed?user=demo&count=10&theme=dark&width=600)
   ```

   Use the standalone link when you want visitors to open the live-refreshing HTML view in a separate tab.

## 3. Personal Websites and Blogs

### Live-refreshing `<iframe>` (`/embed`)

```html
<iframe
  src="https://widget.example/embed?user=demo&amp;count=10&amp;theme=dark&amp;width=600"
  title="Last.fm activity for demo: current track and up to 10 completed scrobbles"
  width="600"
  height="840"
  loading="lazy"
  referrerpolicy="no-referrer"
></iframe>
```

- Renders complete semantic HTML on first load (works with JavaScript disabled).
- When visible in a browser with JavaScript enabled, polls `/api/recent` every 30 seconds, pauses immediately when the tab is hidden, honours `Retry-After` headers, demotes `"Now playing"` to `"Last seen playing"` if freshness expires without a refresh, and clears history after the 5-minute retention limit.
- Logical height follows `240 + 60 * count` CSS pixels (`300` px for `count=1`, `840` px for `count=10`, `1440` px for `count=20`).

### Linked `<img>` snapshot

```html
<a
  href="https://www.last.fm/user/demo"
  rel="noopener noreferrer"
  target="_blank"
  ><img
    src="https://widget.example/widget.png?user=demo&amp;count=10&amp;theme=dark&amp;width=600"
    alt="Last.fm activity for demo: current track and up to 10 completed scrobbles"
    width="600"
    height="840"
    loading="lazy"
    referrerpolicy="no-referrer"
/></a>
```

## 4. Text and Unicode Limitations

- Image renderers (`/widget.svg` and `/widget.png`) convert text to outlined SVG paths using the bundled `NotoSansCJKjp-Regular.otf` font (SIL Open Font License 1.1), supporting ASCII, Latin-1 Supplement, Japanese Kana and CJK Unified Ideographs.
- Unsupported graphemes (such as colour emoji) are replaced with an explicit `?` glyph in visual image rows while preserving the full original text inside the SVG `<desc>` element and HTML `/embed` view.
