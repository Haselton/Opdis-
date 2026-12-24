// SPDX-License-Identifier: MIT
function escape(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

function screenshot(file) {
  if (typeof file !== 'string' || !/^(catalog|app-[1-9][0-9]*)\.(png|jpg)$/.test(file)) return '';
  return `<a href="${file}"><img src="${file}" alt="Open screenshot" loading="lazy"></a>`;
}

function listing(row) {
  const status = row.outcome === 'observed' ? 'Title observed'
    : row.outcome === 'review' ? 'Review page' : row.outcome === 'restricted' ? 'Access restricted' : 'Could not verify';
  return `<article>
    <div><strong class="${row.outcome === 'observed' ? 'seen' : 'check'}">${status}</strong>
    <h3>${escape(row.title || 'No page title')}</h3>
    <code>${escape(row.appId)}</code><small>${escape(row.url)}</small></div>
    ${screenshot(row.image)}
  </article>`;
}

export function renderReport(report) {
  const { catalog, createdAt, discovery, found, rows } = report;
  const audit = report.task === 'audit';
  const title = audit ? 'Google Play link audit' : 'App catalog inspection';
  const scope = discovery === 'browser' ? 'Only links visible in the rendered browser content were considered.'
    : discovery === 'html' ? 'Links came from the catalog HTML.' : 'Link discovery was unavailable.';
  const remaining = found - rows.length;
  const observed = rows.filter(row => row.outcome === 'observed').length;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src file:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · OPDIS</title>
<style>
*{box-sizing:border-box}
body{margin:0 auto;max-width:58rem;padding:clamp(1rem,4vw,3rem);font:1rem/1.5 system-ui,sans-serif;
  color:#152738;background:#f6f8fa;overflow-wrap:anywhere}
header,article,footer{display:flex;align-items:center;justify-content:space-between;gap:1rem}
header{border-top:5px solid #07695d;padding-top:1rem;color:#07695d;font-weight:700;letter-spacing:.06em}
time,small,p,footer{font-size:.9rem;color:#496072;font-weight:400;letter-spacing:normal}
h1{font-size:clamp(1.8rem,5vw,2.7rem);line-height:1.15;letter-spacing:-.035em;margin:1.5rem 0}
article{background:white;border-bottom:1px solid #d1dbe1;padding:1.1rem;break-inside:avoid}
h2,h3{font-size:1.12rem;margin:.25rem 0}small{display:block;margin-top:.25rem}
strong{font-size:.8rem;text-transform:uppercase;letter-spacing:.05em;color:#496072}
.seen{color:#00675b}.check{color:#904500}
a{flex:none;width:9rem}img{display:block;width:100%;border:1px solid #c4ced7;border-radius:.3rem}
section{margin:2rem 0 1rem}section h2{font-size:1.35rem}p{margin:.5rem 0}
footer{margin-top:2rem;border-top:1px solid #c4ced7;padding-top:1rem}
@media(max-width:35rem){header,article{flex-direction:column;align-items:start;gap:.65rem}a{width:100%}}
@media print{body{background:white;padding:0}section{break-after:avoid}a{width:8rem}}
</style>
</head>
<body>
<header>OPDIS · NOCA LITE <time>${escape(createdAt)}</time></header>
<main>
<h1>${title}</h1>
${report.incomplete ? '<p><strong class="check">Incomplete run</strong> · Check the scope and session status before relying on these results.</p>' : ''}
${report.access ? `<p>${escape(report.access.message)}</p>` : ''}
<article><div><strong>HMG app catalog</strong>
<h2>${escape(catalog.title || 'No page title')}</h2><small>${escape(catalog.url)}</small></div>
${screenshot(catalog.image)}</article>
${audit ? `<section>
<h2>Checked ${rows.length} of ${escape(found)} ${found === 1 ? 'link' : 'links'} found</h2>
<p>${scope}${remaining > 0 ? ` ${remaining} left unchecked.` : ''}</p>
${rows.length ? `<p>${observed} with a listing title · ${rows.length - observed} for review</p>
<p>Checks use page titles alone. A title cannot confirm installation or regional availability.</p>` : ''}
</section>
${rows.map(listing).join('\n')}` : '<p>This inspection covers the catalog page only.</p>'}
</main>
<footer>Offline report · Keep any screenshots in the same folder as this file.</footer>
</body>
</html>\n`;
}
