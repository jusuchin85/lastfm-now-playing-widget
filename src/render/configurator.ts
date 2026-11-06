import type { AppConfig } from '../config.js'
import { escapeHtml } from '../shared/markup.js'
import { WIDGET_DEFAULTS, WIDGET_WIDTHS } from '../shared/options.js'
import { SNIPPET_TYPES } from '../shared/snippets.js'

export function renderConfiguratorPage(
  config: Pick<AppConfig, 'publicBaseUrl' | 'serviceEnabled'> | null,
): string {
  const enabled = config?.serviceEnabled === true
  const snippets = SNIPPET_TYPES.map(
    ({ id, label, experimental }) => `
<section class="snippet-panel" aria-labelledby="${id}-heading">
<h3 id="${id}-heading">${escapeHtml(label)}${experimental ? ' (experimental)' : ''}</h3>
<textarea id="snippet-${id}" rows="4" readonly spellcheck="false" aria-labelledby="${id}-heading"></textarea>
<button type="button" data-copy="${id}" disabled>Copy ${escapeHtml(label)}</button>
</section>`,
  ).join('')
  return `<!doctype html>
<html lang="en-AU" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Last.fm widget configurator</title>
<link rel="stylesheet" href="/widget.css">
<link rel="stylesheet" href="/site.css">
<script type="module" src="/assets/browser/configurator.js"></script>
</head>
<body>
<main id="widget-configurator" class="configurator" data-public-origin="${escapeHtml(config?.publicBaseUrl ?? '')}" data-service-enabled="${enabled}">
<header>
<h1>Build your Last.fm widget</h1>
<p>Show a current track and recent listening history on a profile or website.</p>
${enabled ? '' : '<p class="notice" role="status">The listening service is unavailable. Widget generation is temporarily disabled.</p>'}
</header>
<form id="widget-settings" novalidate aria-describedby="form-feedback">
<fieldset${enabled ? '' : ' disabled'}>
<legend>Widget settings</legend>
<label for="user">Last.fm username</label>
<input id="user" name="user" type="text" required maxlength="64" pattern="[A-Za-z0-9_-]{1,64}" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="user-hint">
<p id="user-hint" class="hint">Use a public Last.fm username, not an API key or password.</p>
<label for="count">Completed scrobbles</label>
<input id="count" name="count" type="number" required min="1" max="20" step="1" value="${WIDGET_DEFAULTS.count}" aria-describedby="count-hint">
<p id="count-hint" class="hint">1-20 history entries, in addition to any current track.</p>
<label for="theme">Theme</label>
<select id="theme" name="theme"><option value="dark">Dark</option><option value="light">Light</option></select>
<label for="width">Width</label>
<select id="width" name="width">${WIDGET_WIDTHS.map((width) => `<option value="${width}"${width === WIDGET_DEFAULTS.width ? ' selected' : ''}>${width} pixels</option>`).join('')}</select>
<button type="submit">Generate widget</button>
</fieldset>
</form>
<p id="form-feedback" role="alert" tabindex="-1"></p>
<noscript><p>Enable JavaScript to generate snippets here. The HTML widget itself includes readable initial content without JavaScript.</p></noscript>
<div id="widget-results" hidden>
<section aria-labelledby="preview-heading">
<h2 id="preview-heading">PNG preview</h2>
<p id="preview-status" role="status" aria-live="polite"></p>
<a id="preview-link" target="_blank" rel="noopener noreferrer"><img id="widget-preview" alt="" referrerpolicy="no-referrer" hidden></a>
<p><a id="standalone-link" target="_blank" rel="noopener noreferrer">Open the standalone HTML widget (opens in a new tab)</a></p>
</section>
<section aria-labelledby="snippets-heading">
<h2 id="snippets-heading">Embedding snippets</h2>
<p>AniList Markdown PNG image is verified; other AniList image candidates remain experimental and unverified. Try the PNG candidates before SVG. The standalone link is not an image embed.</p>
<p>Use an iframe only on a site you control or one that explicitly permits it, not in GitHub or AniList profile markup.</p>
${snippets}
<p id="copy-feedback" role="status" aria-live="polite"></p>
</section>
</div>
<section aria-labelledby="freshness-heading">
<h2 id="freshness-heading">Snapshots and refresh timing</h2>
<p>Images are snapshots and do not poll. GitHub Camo, AniList and browser caches can delay changes; there is no guaranteed profile-image refresh interval. Last.fm reporting can also lag behind your listening app.</p>
<p>The HTML widget refreshes while visible and marks stale data explicitly. Every widget credits Last.fm and shows its original check time.</p>
</section>
</main>
</body>
</html>`
}
