// يقرأ المقالات المنشورة والكتب من Firestore (قراءة عامة — لا يحتاج مفاتيح سرية)
const fs = require('fs');
const path = require('path');

const PROJECT = process.env.FIREBASE_PROJECT_ID || 'test-book-2eb74';
const API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyC3-hqM2iYAH4LqaAyOm_Wwo2_jxBS_yh4';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

function fromValue(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
  return null;
}
function fromFields(f) { const o = {}; for (const k in f) o[k] = fromValue(f[k]); return o; }

async function queryCollection(collection, where) {
  const body = { structuredQuery: { from: [{ collectionId: collection }] } };
  if (where) body.structuredQuery.where = { fieldFilter: { field: { fieldPath: where[0] }, op: 'EQUAL', value: { stringValue: where[1] } } };
  const res = await fetch(`${BASE}:runQuery?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Firestore ${collection}: HTTP ${res.status} ${await res.text()}`);
  const rows = await res.json();
  return rows.filter((r) => r.document).map((r) => ({ id: r.document.name.split('/').pop(), ...fromFields(r.document.fields || {}) }));
}
const byDesc = (k) => (a, b) => String(b[k] || '').localeCompare(String(a[k] || ''));
const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const httpImg = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
const jsonLd = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
async function getSetting(key) {
  const res = await fetch(`${BASE}/settings/${key}?key=${API_KEY}`);
  if (!res.ok) return null;
  const d = await res.json();
  return d.fields ? fromFields(d.fields).value : null;
}


const SITE = 'https://waraqmagazine.com';
// يشيل التطويل (ـ) عشان قوقل يطابق العنوان مع بحث الناس
const clean1 = (t) => String(t || '').replace(/\u0640/g, '').replace(/\s+/g, ' ').trim();
const decode = (t) => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const plain = (h) => clean1(decode(String(h || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')));
const cut = (t, n) => (t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, '') + '…');

// الرابط القديم (بالتطويل) — نبقيه يحوّل للجديد
function oldSlug(text) {
  return (text || '').replace(/\s+/g, '-').replace(/[^\u0600-\u06FFa-zA-Z0-9-]/g, '').slice(0, 60);
}
function slug(text) {
  const words = clean1(text).normalize('NFC').replace(/[\u064B-\u065F\u0670]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  let out = '';
  for (const w of words) { if (out && (out + '-' + w).length > 60) break; out = out ? out + '-' + w : w.slice(0, 60); }
  return out;
}
function uniqueSlugs(items) {
  const used = new Set();
  // الأقدم يأخذ الرابط أولاً، فما يتغير رابط منشور إذا نزل عنوان مشابه
  [...items].reverse().forEach((x) => {
    let s = slug(x.title); if (!s) s = String(x.id).replace(/[^a-zA-Z0-9-]/g, '');
    if (used.has(s)) s += '-' + String(x.id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 6);
    used.add(s); x._slug = s;
  });
}

// نص المقالة: نسمح بوسوم التنسيق فقط وبدون أي خصائص أو سكربتات
const OK_TAGS = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'ul', 'ol', 'li', 'blockquote', 'h2', 'h3', 'h4', 'figure', 'figcaption', 'hr']);
function safeBody(html) {
  const src = String(html || '').replace(/\u0640/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|svg|form|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, '');
  if (!/<(p|br|div|h[1-6]|ul|ol|blockquote|figure)\b/i.test(src)) return src.split(/\n\s*\n/).filter((x) => x.trim()).map((x) => `<p>${esc(decode(x.trim())).replace(/\n/g, '<br>')}</p>`).join('\n');
  const txt = (t) => t.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let out = '', last = 0, links = 0;
  const re = /<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  for (let m; (m = re.exec(src));) {
    out += txt(src.slice(last, m.index)); last = re.lastIndex;
    const close = m[1], tag = m[2].toLowerCase() === 'h1' ? 'h2' : m[2].toLowerCase();
    const attr = (k) => { const r = new RegExp(`(?:^|\\s)${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(m[3]); return r ? decode(r[1] || r[2] || '') : ''; };
    if (OK_TAGS.has(tag)) out += `<${close}${tag}>`;
    else if (tag === 'div') out += close ? '</p>' : '<p>';
    else if (tag === 'img' && httpImg(attr('src'))) out += `<img src="${esc(attr('src'))}" alt="${esc(attr('alt'))}" loading="lazy">`;
    else if (tag === 'a') {
      if (close) { if (links) { out += '</a>'; links--; } }
      else if (/^https?:\/\//i.test(attr('href'))) { out += `<a href="${esc(attr('href'))}" rel="noopener nofollow">`; links++; }
    }
  }
  return out + txt(src.slice(last));
}

const dateAr = (d) => (d && !isNaN(Date.parse(d)) ? new Date(d).toLocaleDateString('ar-SA-u-ca-gregory', { year: 'numeric', month: 'long', day: 'numeric' }) : '');
const isoDay = (d) => (d && !isNaN(Date.parse(d)) ? new Date(d).toISOString().slice(0, 10) : '');

function shell({ title, desc, url, type, image, ld, body }) {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https: http:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<meta property="og:site_name" content="مجلة وَرَق">
<meta property="og:locale" content="ar_SA">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:type" content="${type}">
${httpImg(image) ? `<meta property="og:image" content="${esc(image)}">\n<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
${jsonLd(ld)}
<link href="https://fonts.googleapis.com/css2?family=Aref+Ruqaa:wght@700&family=Readex+Pro:wght@300..700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}
body{margin:0;background:#FDFCFA;color:#231815;font-family:'Readex Pro',Tahoma,sans-serif;line-height:2}
header,footer{background:#4E151C;color:#F1E9DA;text-align:center;padding:18px 20px}
header a,footer a{color:#F1E9DA;text-decoration:none;margin:0 10px}
header .logo{display:block;font:700 34px 'Aref Ruqaa',serif;color:#D3B987;margin-bottom:4px}
main{max-width:760px;margin:0 auto;padding:36px 20px 56px}
h1{font:700 34px/1.6 'Aref Ruqaa',serif;margin:0 0 6px;color:#4E151C}
h2{font-size:20px;color:#4E151C;margin:36px 0 10px}
.meta{font-size:14px;color:#6b5d57;margin-bottom:22px}
.lead{font-size:18px;color:#4a3c37}
img{max-width:100%;height:auto;border-radius:6px}
.hero{display:block;margin:0 auto 24px;max-height:520px}
figure{margin:24px 0;text-align:center}figcaption{font-size:13px;color:#6b5d57}
main a{color:#7A1F2B}
ul.list{list-style:none;padding:0;margin:0}ul.list li{padding:12px 0;border-bottom:1px solid #e6ddd0}
ul.list small{display:block;color:#6b5d57}
.open{display:inline-block;margin-top:24px;background:#7A1F2B;color:#fff!important;padding:8px 22px;border-radius:4px;text-decoration:none}
</style>
</head>
<body>
<header><a class="logo" href="/">وَرَق</a><a href="/">الرئيسية</a><a href="/articles/">المقالات</a><a href="/books/">الكتب</a></header>
<main>
${body}
</main>
<footer><a href="/">مجلة وَرَق</a></footer>
</body>
</html>`;
}

const PUBLISHER = { '@type': 'Organization', name: 'مجلة وَرَق', url: SITE + '/' };
const artUrl = (a) => `${SITE}/articles/${a._slug}/`;
const bookUrl = (b) => `${SITE}/books/${b._slug}/`;
const artLi = (a) => `<li><a href="/articles/${esc(a._slug)}/">${esc(clean1(a.title))}</a><small>${esc([clean1(a.author_name), dateAr(a.published_at)].filter(Boolean).join(' · '))}</small></li>`;
const bookLi = (b) => `<li><a href="/books/${esc(b._slug)}/">${esc(clean1(b.title))}</a><small>${esc(clean1(b.author))}</small></li>`;

function articleHTML(a, all) {
  const t = clean1(a.title), lead = plain(a.excerpt), desc = cut(lead || plain(a.body), 155);
  const others = all.filter((x) => x.id !== a.id);
  const related = [...others.filter((x) => x.category === a.category), ...others.filter((x) => x.category !== a.category)].slice(0, 5);
  return shell({
    title: `${t} | مجلة وَرَق`, desc, url: artUrl(a), type: 'article', image: a.image,
    ld: { '@context': 'https://schema.org', '@type': 'Article', headline: t, description: desc, author: a.author_name ? { '@type': 'Person', name: clean1(a.author_name) } : PUBLISHER, datePublished: a.published_at || undefined, image: httpImg(a.image) || undefined, publisher: PUBLISHER, inLanguage: 'ar', mainEntityOfPage: artUrl(a) },
    body: `<article>
<h1>${esc(t)}</h1>
<div class="meta">${esc([clean1(a.author_name), clean1(a.category), dateAr(a.published_at)].filter(Boolean).join(' · '))}</div>
${httpImg(a.image) ? `<img class="hero" src="${esc(a.image)}" alt="${esc(t)}">` : ''}
${lead ? `<p class="lead">${esc(lead)}</p>` : ''}
${safeBody(a.body)}
</article>
<a class="open" href="/#art/${esc(a.id)}">التعليقات والمشاركة في وَرَق</a>
${related.length ? `<h2>اقرأ أيضًا</h2>\n<ul class="list">${related.map(artLi).join('')}</ul>` : ''}`,
  });
}

function bookHTML(b) {
  const t = clean1(b.title), about = plain(b.description || b.desc), desc = cut(about || t, 155);
  return shell({
    title: `${t}${b.author ? ' - ' + clean1(b.author) : ''} | مجلة وَرَق`, desc, url: bookUrl(b), type: 'book', image: b.image,
    ld: { '@context': 'https://schema.org', '@type': 'Book', name: t, author: b.author ? { '@type': 'Person', name: clean1(b.author) } : undefined, genre: b.genre || undefined, description: about, image: httpImg(b.image) || undefined, inLanguage: 'ar', url: bookUrl(b) },
    body: `<h1>${esc(t)}</h1>
<div class="meta">${esc([clean1(b.author), clean1(b.genre)].filter(Boolean).join(' · '))}</div>
${httpImg(b.image) ? `<img class="hero" src="${esc(b.image)}" alt="${esc('غلاف ' + t)}">` : ''}
<p>${esc(about)}</p>
<a class="open" href="/#book/${esc(b.id)}">الكتاب في وَرَق</a>`,
  });
}

function listHTML(kind, name, desc, items, li) {
  return shell({ title: `${name} | مجلة وَرَق`, desc, url: `${SITE}/${kind}/`, type: 'website',
    ld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name, url: `${SITE}/${kind}/`, inLanguage: 'ar' },
    body: `<h1>${name}</h1>\n<ul class="list">${items.map(li).join('\n')}</ul>` });
}

// يكتب صفحة العنصر، ويبقي الرابط القديم يحوّل لها
function writeItem(kind, x, html, taken) {
  const dir = path.join(kind, x._slug); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  const old = oldSlug(x.title);
  if (!old || taken.has(old)) return;
  const u = `${SITE}/${kind}/${x._slug}/`, od = path.join(kind, old);
  fs.mkdirSync(od, { recursive: true });
  fs.writeFileSync(path.join(od, 'index.html'), `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>${esc(clean1(x.title))}</title><link rel="canonical" href="${esc(u)}"><meta http-equiv="refresh" content="0; url=${esc(u)}"></head><body><a href="${esc(u)}">${esc(clean1(x.title))}</a></body></html>`);
}

// روابط حقيقية في تذييل الرئيسية يتبعها قوقل (تُضاف مرة واحدة)
function linkHome() {
  const html = fs.readFileSync('index.html', 'utf8');
  if (html.includes('href="/articles/"')) return;
  const mark = '<a id="fl-writers">الكتّاب</a>';
  if (!html.includes(mark)) { console.warn('⚠ ما لقيت مكان روابط الفهرس في index.html'); return; }
  fs.writeFileSync('index.html', html.replace(mark, mark + '<a href="/articles/">فهرس المقالات</a><a href="/books/">فهرس الكتب</a>'));
}

async function generate() {
  const urls = ['<url><loc>https://waraqmagazine.com/</loc></url>'];
  // remove old generated pages so hidden/archived/deleted items disappear from the site and the sitemap
  ['articles', 'books', 'pages'].forEach((d) => { if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true }); });

  // مقالات
  const now = new Date();
  const arts = (await queryCollection('articles', ['status', 'published'])).filter((a) => !a.published_at || new Date(a.published_at) <= now).sort(byDesc('published_at'));
  if (arts && arts.length) {
    fs.mkdirSync('articles', { recursive: true });
    uniqueSlugs(arts);
    const taken = new Set(arts.map((a) => a._slug));
    for (const a of arts) {
      writeItem('articles', a, articleHTML(a, arts), taken);
      urls.push(`<url><loc>${encodeURI(artUrl(a))}</loc>${isoDay(a.published_at) ? `<lastmod>${isoDay(a.published_at)}</lastmod>` : ''}</url>`);
    }
    fs.writeFileSync('articles/index.html', listHTML('articles', 'المقالات والأخبار', 'كل مقالات وأخبار مجلة وَرَق: نقد أدبي، مراجعات، ترشيحات كتب، وأخبار ثقافية.', arts, artLi));
    urls.push(`<url><loc>${SITE}/articles/</loc></url>`);
    console.log(`✓ ${arts.length} مقالة`);
  }

  // كتب
  const books = (await queryCollection('books')).filter((b) => b.archived !== true).sort(byDesc('created_at'));
  if (books && books.length) {
    fs.mkdirSync('books', { recursive: true });
    uniqueSlugs(books);
    const taken = new Set(books.map((b) => b._slug));
    for (const b of books) {
      writeItem('books', b, bookHTML(b), taken);
      urls.push(`<url><loc>${encodeURI(bookUrl(b))}</loc></url>`);
    }
    fs.writeFileSync('books/index.html', listHTML('books', 'الكتب', 'الكتب التي تعرضها مجلة وَرَق.', books, bookLi));
    urls.push(`<url><loc>${SITE}/books/</loc></url>`);
    console.log(`✓ ${books.length} كتاب`);
  }

  // صفحات مخصصة من لوحة التحكم
  const pages = (await getSetting('pages')) || [];
  for (const pg of pages) {
    if (!pg || !pg.id || pg.hidden) continue;
    const dir = path.join('pages', String(pg.id).replace(/[^a-z0-9_-]/gi, ''));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(pg.title)} | وَرَق</title><meta name="description" content="${esc(pg.subtitle || pg.title)}"><meta property="og:title" content="${esc(pg.title)} | وَرَق"><link rel="canonical" href="https://waraqmagazine.com/pages/${pg.id}/"><meta http-equiv="refresh" content="0; url=https://waraqmagazine.com/#p-${pg.id}"></head><body><h1>${esc(pg.title)}</h1><p>${esc(pg.subtitle || '')}</p><p><a href="https://waraqmagazine.com/#p-${pg.id}">افتح الصفحة على وَرَق</a></p></body></html>`);
    urls.push(`<url><loc>https://waraqmagazine.com/pages/${pg.id}/</loc></url>`);
  }
  if (pages.length) console.log(`✓ ${pages.length} صفحة مخصصة`);

  // data.js: نسخة محلية محدّثة للعرض الفوري (بدون المخفي والمؤرشف والمجدول)
  const clean = (o, keys) => { const r = {}; keys.forEach((k) => { if (o[k] !== undefined && o[k] !== null) r[k] = typeof o[k] === 'string' && k !== 'body' && k !== 'image' ? o[k].replace(/</g, '‹').replace(/>/g, '›').replace(/"/g, '”') : o[k]; }); return r; };
  const artKeys = ['id', 'title', 'author_name', 'category', 'badge', 'published_at', 'excerpt', 'body', 'image', 'status'];
  const settingsRows = (await queryCollection('settings')).filter((r) => !String(r.id).startsWith('media_')).map((r) => ({ key: r.id, value: r.value }));
  const snapshot = {
    articles: arts.filter((a) => a.category !== 'أخبار').map((a) => clean(a, artKeys)),
    news: arts.filter((a) => a.category === 'أخبار').map((a) => clean(a, artKeys)),
    books: books.map((b) => clean(b, ['id', 'title', 'author', 'genre', 'stars', 'description', 'quote', 'url', 'color', 'image', 'created_at'])),
    settings: settingsRows,
  };
  fs.writeFileSync('data.js', '/* وَرَق — نسخة محلية تُحدَّث يومياً تلقائياً من قاعدة البيانات. لا تعدّلها يدوياً. */\nwindow.WARAQ_DATA = ' + JSON.stringify(snapshot, null, 1).replace(/<\/script/gi, '<\/script') + ';\n');
  console.log(`✓ data.js: ${snapshot.articles.length} مقالة، ${snapshot.news.length} خبر، ${snapshot.books.length} كتاب`);

  // sitemap
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>`;
  fs.writeFileSync('sitemap.xml', sitemap);
  console.log(`✓ sitemap: ${urls.length} رابط`);
  linkHome();
}

generate().catch(e => { console.error(e); process.exit(1); });
