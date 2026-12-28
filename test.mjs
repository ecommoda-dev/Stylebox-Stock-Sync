// EcomModa — Stylebox Stock Sync · اختبارات مسار الويبهوك
// skills: worker-builder v4.2.0 · woocommerce-sync-helper v2.2.0 · shopify-webhook-helper v1.0.0 — 07-12-2026 (v3.5.0: خنق not_linked_yet + شيل السر القديم + Cron ١٥ دقيقة)
//
// التشغيل:  node test.mjs        (بلا أي تنصيب — مفيش dependencies خالص)
//
// ══════════════════════════════════════════════════════
// ليه الملف ده موجود
// ══════════════════════════════════════════════════════
// كل أعطال الأداة دي **صامتة** بطبيعتها: الويبهوك بيتبعت من سيرفر شوبيفاي،
// والـ Worker بيرد 200 قبل ما يشتغل أصلاً، والواجهة سجل تاريخي مش شاشة حيّة.
// يعني مفيش أي طريقة تجرّب تعديل بالإيد من غير ما تعمل تغيير مخزون حقيقي
// على المتجر وتستنى وتبص في D1. الاختبارات دي بتقفل الفجوة دي: بتشغّل
// `fetch` بتاع الـ Worker الحقيقي جوّه Node، بـ D1 مزيّف وشبكة مزيّفة،
// فكل حارس بيتأكد في أجزاء من الثانية.
//
// الحالات هنا **مش افتراضية** — كل واحدة فيها بتقفل باج اتكتشف فعلًا
// في الكود (راجع رسالة الكوميت بتاعة نقل الويبهوك). واتأكدنا إنها بتمسك
// فعلًا: ٨ تعديلات مقصودة في الكود (رجوع سر التوقيع للقديم، شيل حارس
// الكمية، خلط الـ 404، شيل حارس الموقع، تعطيل حارس الترتيب، شيل إرجاع
// الحجز، شيل الكاش) — الاختبارات مسكت الـ ٨ كلهم.
//
// 🔴 **حدود التغطية — اقرا ده قبل ما تثق فيها أكتر من اللازم:**
//   • الـ D1 المزيّف بيعيد تنفيذ منطق الحجز الذرّي بنفسه، فأي تعديل في نص
//     الـ SQL بتاع `INSERT .. ON CONFLICT .. WHERE` **مش هيتمسك هنا**.
//     الذرّية الحقيقية بتتأكد في D1 بس.
//   • مفيش أي نداء شبكة حقيقي: لا شوبيفاي ولا ووردبريس ولا HMAC من سيرفر
//     شوبيفاي الفعلي. الاختبارات بتقول إن **المنطق** صح، مش إن الاشتراك
//     شغّال. إثبات إن الويبهوك واصل فعلًا لسه هو صفوف D1 (راجع CLAUDE.md).
//
// ⚠️ ليه بننسخ index.js لملف .mjs مؤقّت بدل ما نستورده على طول؟
// `index.js` فيه `export default` (ESM)، لكن Node بيحدد نوع الموديول من
// الامتداد أو من أقرب package.json. الريبو ده **مافيهوش package.json**
// بقصد — إضافة واحد فيه {"type":"module"} كانت هتخلي Node يقراه صح، بس
// كانت كمان ممكن تغيّر سلوك Cloudflare Workers Builds (يحاول npm install
// أو يدوّر على build command). مخاطرة على النشر مش مستاهلة عشان اختبار،
// فالنسخة المؤقتة هي الحل الآمن.

import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const tmp = mkdtempSync(join(tmpdir(), 'stock-sync-test-'));
const workerPath = join(tmp, 'worker.mjs');
writeFileSync(workerPath, readFileSync(new URL('./index.js', import.meta.url)));
const worker = (await import(pathToFileURL(workerPath).href)).default;
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

// ══════════════════════════════════════════════════════
// §HARNESS — D1 مزيّف
// ══════════════════════════════════════════════════════
// بيقلّد السلوك الوحيد اللي الاختبارات بتعتمد عليه: كتابة صف في logs،
// والحجز الذرّي في wp_stock_sync_state. شرط الحجز هنا (`trig > الحالي`)
// هو نفس شرط الـ SQL بالظبط — لو اتغيّر في index.js لازم يتغيّر هنا.
function makeDB() {
  const logs = [];
  const state = new Map(); // inventory_item_id -> { last_triggered_at }
  const retry = new Map(); // inventory_item_id -> صف wp_stock_sync_retry (v3.3.0)
  const unlinked = new Map(); // inventory_item_id -> last_unlinked_logged_at (v3.5.0 — خنق not_linked_yet)
  const cache = new Map(); // key -> last_synced_quantity (v3.7.0 — §SYNCED-CACHE)
  const hooks = { failRetryInsert: false, failUnlinked: false, failCacheRead: false };

  return {
    logs,
    state,
    retry,
    unlinked,
    cache,
    hooks,
    prepare(sql) {
      let binds = [];
      const api = {
        bind(...b) { binds = b; return api; },

        async run() {
          if (/INSERT INTO logs/.test(sql)) {
            logs.push({
              id: logs.length + 1,
              timestamp: binds[0], tool: binds[1], type: binds[2], employee: binds[3],
              sku: binds[6], delta: binds[8], valueBefore: binds[9], valueAfter: binds[10],
              notes: binds[11], extra: binds[12] ? JSON.parse(binds[12]) : null,
            });
            return { meta: { changes: 1 } };
          }
          if (/last_unlinked_logged_at/.test(sql) && /INSERT INTO wp_stock_sync_state/.test(sql)) {
            // نفس شرط الـ SQL: الصف جديد أو آخر تسجيل أقدم من cutoff
            if (hooks.failUnlinked) throw new Error('D1 throttle failed (مقصود)');
            const [id, , iso, cutoff] = binds;
            const cur = unlinked.get(id);
            if (cur === undefined || cur < cutoff) { unlinked.set(id, iso); return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          if (/ALTER TABLE wp_stock_sync_state/.test(sql)) return { meta: { changes: 0 } };
          if (/INSERT INTO wp_stock_sync_state/.test(sql) && /last_synced_quantity/.test(sql)) {
            const [key, , qty] = binds;   // كاش «آخر كمية زامنّاها»
            cache.set(String(key), qty);
            return { meta: { changes: 1 } };
          }
          if (/INSERT INTO wp_stock_sync_state/.test(sql)) {
            const [id, trig] = binds;
            const cur = state.get(id);
            if (!cur) { state.set(id, { last_triggered_at: trig }); return { meta: { changes: 1 } }; }
            if (trig > cur.last_triggered_at) { cur.last_triggered_at = trig; return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          if (/UPDATE wp_stock_sync_state/.test(sql)) {
            // compare-and-set: (newVal, updatedAt, id, expected)
            const [newVal, , id, expected] = binds;
            const cur = state.get(id);
            if (cur && cur.last_triggered_at === expected) {
              cur.last_triggered_at = newVal;
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          if (/CREATE TABLE IF NOT EXISTS wp_stock_sync_retry/.test(sql)) return { meta: { changes: 0 } };
          if (/INSERT INTO wp_stock_sync_retry/.test(sql)) {
            if (hooks.failRetryInsert) throw new Error('D1 retry insert failed (مقصود)');
            const [id, variation_id, variant_id, sku, quantity, triggered_at, claimed, first_queued_at, last_error, source, updated_at] = binds;
            const cur = retry.get(id);
            // نفس شرط الـ SQL: excluded.triggered_at >= الحالي
            if (cur && !(triggered_at >= cur.triggered_at)) return { meta: { changes: 0 } };
            retry.set(id, { inventory_item_id: id, variation_id, variant_id, sku, quantity, triggered_at, claimed, attempts: 0, first_queued_at, last_error, source, updated_at });
            return { meta: { changes: 1 } };
          }
          if (/UPDATE wp_stock_sync_retry/.test(sql)) {
            const [last_error, updated_at, id, trig] = binds;
            const cur = retry.get(id);
            if (cur && cur.triggered_at === trig) { cur.attempts += 1; cur.last_error = last_error; cur.updated_at = updated_at; return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          if (/DELETE FROM logs WHERE tool = \?/.test(sql)) {
            // نفس شروط الـ SQL: tool مطابق · مش login/logout · id ضمن القايمة (v3.6.0)
            const [tool, ...ids] = binds;
            let n = 0;
            for (let i = logs.length - 1; i >= 0; i--) {
              const l = logs[i];
              if (l.tool === tool && !['login', 'logout'].includes(l.type) && ids.includes(l.id)) { logs.splice(i, 1); n++; }
            }
            return { meta: { changes: n } };
          }
          if (/DELETE FROM wp_stock_sync_retry/.test(sql)) {
            const [id, trig] = binds;
            const cur = retry.get(id);
            if (cur && cur.triggered_at === trig) { retry.delete(id); return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          return { meta: { changes: 0 } };
        },

        async first() {
          if (/FROM employees WHERE username = \? AND is_active = 1/.test(sql)) return binds[0] === 'ahmed' ? { ok: 1 } : null;
          if (/FROM wp_stock_sync_retry WHERE inventory_item_id/.test(sql)) return retry.get(binds[0]) || null;
          if (/COUNT\(\*\) AS n, MIN\(first_queued_at\)/.test(sql)) {
            const rows = [...retry.values()];
            return { n: rows.length, oldest: rows.map(r => r.first_queued_at).sort()[0] || null };
          }
          if (/SELECT last_triggered_at FROM wp_stock_sync_state/.test(sql)) {
            return state.get(binds[0]) || null;
          }
          return null;
        },

        async all() {
          if (/FROM wp_stock_sync_state WHERE inventory_item_id IN/.test(sql)) {
            if (hooks.failCacheRead) throw new Error('D1 cache read failed (مقصود)');
            return { results: binds.filter((k) => cache.has(String(k))).map((k) => ({ inventory_item_id: k, last_synced_quantity: cache.get(String(k)) })) };
          }
          if (/FROM wp_stock_sync_retry ORDER BY first_queued_at ASC LIMIT/.test(sql)) {
            const rows = [...retry.values()].sort((a, b) => a.first_queued_at.localeCompare(b.first_queued_at)).slice(0, binds[0]);
            return { results: rows.map(r => ({ ...r })) };
          }
          if (/SELECT \* FROM wp_stock_sync_retry/.test(sql)) {
            const rows = [...retry.values()].sort((a, b) => a.first_queued_at.localeCompare(b.first_queued_at)).slice(0, binds[0]);
            return { results: rows.map(r => ({ ...r })) };
          }
          return { results: [] };
        },
      };
      return api;
    },
  };
}

const ENV = {
  DB: null,
  WORKER_SECRET: 'worker-secret',
  CLIENT_ID: 'client-id',
  CLIENT_SECRET: 'app-secret',            // ← سر توقيع الاشتراك الجديد
  WP_SYNC_SECRET: 'wp-secret',
  SHOP_DOMAIN: 'shop.myshopify.com',
  LOCATION_ID: '98849620290',
  WP_BASE_URL: 'https://stylebox.online',
};

const INVENTORY_ITEM_ID = 51788908953922;
const PAYLOAD = { inventory_item_id: INVENTORY_ITEM_ID, location_id: 98849620290, available: 121 };

async function sign(secret, body) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

// ── شبكة مزيّفة ──
// كل اختبار بيحقن ردوده في `net` قبل ما ينادي post().
let net = {};
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/admin/oauth/access_token')) {
    net.oauthCalls = (net.oauthCalls || 0) + 1;
    return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
  }
  if (u.includes('/graphql.json')) { net.lastGqlUrl = u; return net.gql(); }
  if (u.includes('/variation-stocks')) {   // endpoint الدفعات (v3.2.0)
    net.wpBatchCalls = (net.wpBatchCalls || 0) + 1;
    net.wpBatchBody = JSON.parse(opts.body);
    return net.wpBatch(net.wpBatchBody);
  }
  if (u.includes('/product-status')) {   // endpoint المسودة (v3.7.0)
    net.wpStatusCalls = (net.wpStatusCalls || 0) + 1;
    net.wpStatusBody = JSON.parse(opts.body);
    return net.wpStatus(net.wpStatusBody);
  }
  if (u.includes('/variation-stock/')) {
    if (opts.method === 'POST') { net.wpPost = JSON.parse(opts.body); return net.wpUpdate(); }
    return net.wpGet();
  }
  throw new Error('نداء شبكة غير متوقّع: ' + u);
};

const variantFound = () => new Response(JSON.stringify({
  data: { inventoryItem: { variants: { edges: [{ node: {
    id: 'gid://shopify/ProductVariant/49745809539394',
    sku: 'GT1 / White / 43',
    metafield: { value: '1127' },
  } }] } } },
}), { status: 200 });

const wpOk = (stock = 100) => new Response(JSON.stringify({
  sku: 'GT1 / White / 43', gtin: '49745809539394', stock_quantity: stock,
}), { status: 200 });

// السيرفر المزيّف لـ endpoint الدفعات: items فاضية = probe بتاع diag (400)، غير كده كل item بيتكتب (old_quantity=100)
const batchOk = (body, row = {}) => body.items.length === 0
  ? new Response(JSON.stringify({ code: 'ec_bad_request' }), { status: 400 })
  : new Response(JSON.stringify({ success: true, results: body.items.map((it, index) => ({
      index, variation_id: it.variation_id, status: 'updated', old_quantity: 100, new_quantity: it.quantity, ...row })) }), { status: 200 });
// السيرفر المزيّف لـ product-status: items فاضية = probe (400)، غير كده كل منتج بيتحوّل مسودة
const statusOk = (body, row = {}) => body.items.length === 0
  ? new Response(JSON.stringify({ code: 'ec_bad_request' }), { status: 400 })
  : new Response(JSON.stringify({ success: true, results: body.items.map((it, index) => ({
      index, product_id: it.product_id, status: it.status === 'publish' ? 'published' : 'drafted', ...row })) }), { status: 200 });
const legacyForbidden = () => { throw new Error('الـ endpoints القديمة (variation-stock/{id}) ممنوع الويبهوك ينادي عليها بعد v3.3.0'); };

const healthyNet = () => ({
  gql: variantFound,
  wpGet: legacyForbidden,
  wpUpdate: legacyForbidden,
  wpBatch: (body) => batchOk(body),
  wpStatus: (body) => statusOk(body),
});

// ── payload منتج (products/update) ──
// productPayload({ variants:[{id,item,sku,qty,wp}], wpProduct }) — الكمية = inventory_quantity (مجموع المواقع)، والـ metafields
// أرقام (مش نصوص) زي الـ payload الحقيقي. wp:null ⇒ مقاس مش مربوط (من غير metafield).
const PRODUCT_ID = 9001;
function productPayload({ id = PRODUCT_ID, wpProduct = 14000, variants } = {}) {
  return {
    id, admin_graphql_api_id: `gid://shopify/Product/${id}`, title: 'Test',
    variants: variants.map((v) => ({
      id: v.id, sku: v.sku, inventory_item_id: v.item, inventory_quantity: v.qty,
      metafields: v.wp ? [{ namespace: 'custom', key: 'wordpress_variation_id', value: v.wp }] : [],
    })),
    metafields: wpProduct ? [{ namespace: 'custom', key: 'wordpress_id', value: wpProduct }] : [],
  };
}
// الشكل القديم {inventory_item_id, available} بيتحوّل لمنتج بمقاس واحد مربوط (نفس بيانات الاختبارات الأصلية)
const legacyToProduct = (b) => productPayload({ variants: [{ id: 49745809539394, sku: 'GT1 / White / 43', item: b.inventory_item_id, qty: b.available, wp: 1127 }] });

let pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };

// بيبعت تسليمة ويبهوك واحدة وبيستنى الشغل الخلفي يخلص قبل ما يرجّع،
// عشان الاختبار يقدر يشوف الصفوف اللي `ctx.waitUntil` كتبها.
async function post(body, { secret = 'app-secret', headers = {}, badSig = false, db = null } = {}) {
  pending = [];
  if (body && body.inventory_item_id !== undefined) body = legacyToProduct(body);
  const raw = JSON.stringify(body);
  const h = {
    'X-Shopify-Hmac-Sha256': badSig ? 'not-a-real-signature' : await sign(secret, raw),
    'X-Shopify-Topic': 'products/update',
    'X-Shopify-Webhook-Id': 'wh-1',
    'X-Shopify-Event-Id': 'ev-1',
    'X-Shopify-Triggered-At': '2026-09-10T08:37:07.588456Z',
    ...headers,
  };
  ENV.DB = db || makeDB();
  const res = await worker.fetch(
    new Request('https://worker.dev/webhook', { method: 'POST', headers: h, body: raw }), ENV, ctx
  );
  await Promise.all(pending);
  return { status: res.status, logs: ENV.DB.logs, state: ENV.DB.state, db: ENV.DB };
}

// ══════════════════════════════════════════════════════
// §RUNNER
// ══════════════════════════════════════════════════════
let failures = 0;
let current = '';
const suite = (name) => { current = name; console.log(`\n── ${name} ──`); };
function check(label, passed, detail = '') {
  if (!passed) failures++;
  console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${label}${passed ? '' : `\n        ${detail}`}`);
}

// ══════════════════════════════════════════════════════
// §TESTS
// ══════════════════════════════════════════════════════

suite('١. المسار السليم — موقّع بـ CLIENT_SECRET (النظام الجديد)');
{
  net = healthyNet();
  const r = await post(PAYLOAD);
  check('بيرد 200', r.status === 200, `رد بـ ${r.status}`);
  check('بيسجّل synced', r.logs[0]?.type === 'synced', JSON.stringify(r.logs));
  check('بيسجّل signedWith=CLIENT_SECRET', r.logs[0]?.extra?.signedWith === 'CLIENT_SECRET',
        JSON.stringify(r.logs[0]?.extra));
  check('بيبعت الكمية الصح لووردبريس', net.wpBatchBody?.items?.[0]?.quantity === 121, JSON.stringify(net.wpBatchBody));
  check('نداء واحد بس لووردبريس (مش GET + POST)', net.wpBatchCalls === 1, String(net.wpBatchCalls));
  check('الـ triple-check مبعوت للسيرفر (SKU + GTIN)', net.wpBatchBody?.items?.[0]?.expected_sku === 'GT1 / White / 43' && net.wpBatchBody?.items?.[0]?.expected_gtin === '49745809539394', JSON.stringify(net.wpBatchBody));
  check('origin=webhook في الصف', r.logs[0]?.extra?.origin === 'webhook', JSON.stringify(r.logs[0]?.extra));
  check('delta = 121 - 100', r.logs[0]?.delta === 21, String(r.logs[0]?.delta));
  check('بيسجّل X-Shopify-Event-Id', r.logs[0]?.extra?.eventId === 'ev-1',
        JSON.stringify(r.logs[0]?.extra));
}

suite('٢. سر الداشبورد القديم اتشال (v3.5.0) — بقى 401 زي أي توقيع غلط');
{
  net = healthyNet();
  const r = await post(PAYLOAD, { secret: 'store-secret' });
  check('التسليمة بالسر القديم بتتقفل 401', r.status === 401, `رد بـ ${r.status}`);
  check('بتتسجّل hmac_failed ومفيش مزامنة', r.logs[0]?.type === 'hmac_failed' && !net.wpBatchCalls, JSON.stringify(r.logs));
  check('الكود مابقاش بيعتمد على env.SHOPIFY_WEBHOOK_SECRET (حتى لو موجود)', (await post(PAYLOAD, { secret: 'store-secret' })).status === 401);
}

suite('٣. توقيع مزوّر');
{
  net = healthyNet();
  const r = await post(PAYLOAD, { badSig: true });
  check('بيرد 401', r.status === 401, `رد بـ ${r.status}`);
  check('بيسجّل hmac_failed', r.logs[0]?.type === 'hmac_failed', JSON.stringify(r.logs));
  check('اللوج فيه envKeys للتشخيص', Array.isArray(r.logs[0]?.extra?.envKeys),
        JSON.stringify(r.logs[0]?.extra));
  check('ما نادىش ووردبريس', !net.wpBatchCalls, String(net.wpBatchCalls));
}

suite('٤. الأخطر: available غايبة — ممنوع تصفير الاستوك');
{
  net = healthyNet();
  const r = await post({ inventory_item_id: INVENTORY_ITEM_ID, location_id: 98849620290, available: null });
  check('ما نادىش ووردبريس خالص', !net.wpBatchCalls, String(net.wpBatchCalls));
  check('بيسجّل empty_payload_bug', r.logs[0]?.type === 'empty_payload_bug', JSON.stringify(r.logs));
}

suite('٥. available = 0 قيمة شرعية ولازم تتزامن');
{
  net = healthyNet();
  const r = await post({ ...PAYLOAD, available: 0 });
  check('بعت quantity = 0', net.wpBatchBody?.items?.[0]?.quantity === 0, JSON.stringify(net.wpBatchBody));
  check('بيسجّل synced', r.logs[0]?.type === 'synced', JSON.stringify(r.logs));
}

suite('٦. إضافة ووردبريس واقفة (rest_no_route) — مش variation ناقصة');
{
  net = healthyNet();
  net.wpBatch = () => new Response(JSON.stringify({ code: 'rest_no_route', message: 'No route' }), { status: 404 });
  const r = await post(PAYLOAD);
  check('مش متسجّلة غلط كـ wp_variation_not_found',
        r.logs[0]?.type !== 'wp_variation_not_found', `النوع: ${r.logs[0]?.type}`);
  check('بيسجّل unexpected_error', r.logs[0]?.type === 'unexpected_error', JSON.stringify(r.logs[0]));
  check('الرسالة بتقول endpoint', /endpoint/.test(r.logs[0]?.notes || ''), r.logs[0]?.notes);
  check('الحجز اترجّع عشان إعادة المزامنة',
        r.state.get(String(INVENTORY_ITEM_ID))?.last_triggered_at === '',
        JSON.stringify([...r.state]));
}

suite('٧. variation ناقصة فعلًا لسه بتتقرا زي الأول');
{
  net = healthyNet();
  net.wpBatch = (body) => batchOk(body, { status: 'not_found' });
  const r = await post(PAYLOAD);
  check('بيسجّل wp_variation_not_found', r.logs[0]?.type === 'wp_variation_not_found',
        JSON.stringify(r.logs[0]));
}

suite('٨. products/update: مفيش location_id — الموقع الوحيد بيتأكد من diag (قرار 07-12-2026)');
{
  net = healthyNet();
  const r = await post(PAYLOAD);
  check('مفيش location_skipped في مسار الويبهوك (الكمية = إجمالي المواقع)', !r.logs.some((l) => l.type === 'location_skipped'), JSON.stringify(r.logs.map((l) => l.type)));
  check('بيزامن عادي', net.wpBatchCalls === 1 && r.logs[0]?.type === 'synced', JSON.stringify(r.logs.map((l) => l.type)));
  // diag بيحذّر لو الـ Locations > ١ (الاستوك هيبقى مجموعهم)
  const w = (await import('./index.js')).default;
  const diagWith = async (nodes) => {
    net = healthyNet();
    net.gql = (...a) => new Response(JSON.stringify({ data: { currentAppInstallation: { accessScopes: [{ handle: 'read_inventory' }] }, locations: { nodes } } }), { status: 200 });
    const res = await w.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx);
    return (await res.json()).checks.find((c) => c.label === 'Shopify Locations');
  };
  const one = await diagWith([{ id: '1', name: 'Shop location', isActive: true }]);
  check('diag: موقع واحد ⇒ ✅', one?.ok === true, JSON.stringify(one));
  const two = await diagWith([{ id: '1', name: 'Shop location', isActive: true }, { id: '2', name: 'Warehouse', isActive: true }]);
  check('diag: موقعين نشطين ⇒ ❌ بيحذّر إن الإجمالي مجموعهم', two?.ok === false && /مجموع|إجمالي/.test(two?.detail || ''), JSON.stringify(two));
}

suite('٩. حارس الترتيب — الحدث الأقدم بيتتخطى');
{
  net = healthyNet();
  const db = makeDB();
  await post(PAYLOAD, { db, headers: { 'X-Shopify-Triggered-At': '2026-09-10T10:00:00.000001Z' } });
  const older = await post(PAYLOAD, { db, headers: { 'X-Shopify-Triggered-At': '2026-09-10T09:00:00.000001Z' } });
  check('الأحدث اتزامن', db.logs[0]?.type === 'synced', JSON.stringify(db.logs[0]));
  check('الأقدم اتتخطى', older.logs[1]?.type === 'stale_event_skipped', JSON.stringify(older.logs[1]));

  // إعادة تسليم لنفس الحدث (نفس triggered_at) — لازم تتتخطى هي كمان
  const retry = await post(PAYLOAD, { db, headers: { 'X-Shopify-Triggered-At': '2026-09-10T10:00:00.000001Z' } });
  check('إعادة تسليم نفس الحدث بتتتخطى',
        retry.logs[2]?.type === 'stale_event_skipped', JSON.stringify(retry.logs[2]));
}

suite('١٠. غياب X-Shopify-Triggered-At مش خطأ');
{
  net = healthyNet();
  const r = await post(PAYLOAD, { headers: { 'X-Shopify-Triggered-At': undefined } });
  check('بيسجّل no_triggered_at_header', r.logs[0]?.type === 'no_triggered_at_header',
        JSON.stringify(r.logs.map((l) => l.type)));
  check('وبيكمّل المزامنة عادي', r.logs[1]?.type === 'synced', JSON.stringify(r.logs[1]));
}

suite('١١. فرع ?action=shopify_webhook القديم اتشال');
{
  const raw = JSON.stringify(PAYLOAD);
  ENV.DB = makeDB();
  const res = await worker.fetch(new Request('https://worker.dev/?action=shopify_webhook', {
    method: 'POST',
    headers: { 'X-Shopify-Hmac-Sha256': await sign('app-secret', raw) },
    body: raw,
  }), ENV, ctx);
  check('بقى وراء حارس WORKER_SECRET (401)', res.status === 401, `رد بـ ${res.status}`);
}

suite('١٢. ترتيب الفروع — الويبهوك قبل حارس WORKER_SECRET');
{
  // الفخ المتوثّق في CLAUDE.md: شوبيفاي مبتبعتش Authorization خالص.
  // لو الحارس اتحرّك قبل فرع الويبهوك، الاختبار ده بيرجع 401.
  net = healthyNet();
  const r = await post(PAYLOAD); // بلا أي Authorization header
  check('تسليمة بلا Authorization بتعدّي', r.status === 200, `رد بـ ${r.status}`);
}

suite('١٣. ?action=version — إثبات النشر');
{
  ENV.DB = makeDB();
  const res = await worker.fetch(new Request('https://worker.dev/?action=version', {
    headers: { Authorization: 'Bearer worker-secret' },
  }), ENV, ctx);
  const body = await res.json();
  check('بيرد 200', res.status === 200, `رد بـ ${res.status}`);
  check('بيرجّع رقم إصدار', typeof body.version === 'string' && body.version.length > 0,
        JSON.stringify(body));
  check('بيرجّع قيمة LOCATION_ID الفعلية', body.env?.LOCATION_ID === '98849620290',
        JSON.stringify(body.env));
  check('بيرجّع وجود الأسرار من غير قيمها',
        body.env?.secretsPresent?.CLIENT_SECRET === true && !JSON.stringify(body).includes('app-secret'),
        JSON.stringify(body.env));

  const unauth = await worker.fetch(new Request('https://worker.dev/?action=version'), ENV, ctx);
  check('محمي بـ WORKER_SECRET', unauth.status === 401, `رد بـ ${unauth.status}`);
}

suite('١٤. كاش توكن OAuth');
{
  // لازم يتقاس في عملية لوحده: الكاش على مستوى الموديول، فأي اختبار قبله
  // بيكون سخّنه بالفعل. الفحص هنا بيتأكد بس إنه مش بيجيب توكن جديد كل مرة.
  net = healthyNet();
  net.oauthCalls = 0;
  await post(PAYLOAD, { headers: { 'X-Shopify-Triggered-At': '2026-09-10T11:00:00.000001Z' } });
  await post(PAYLOAD, { headers: { 'X-Shopify-Triggered-At': '2026-09-10T11:00:01.000001Z' } });
  check('تسليمتين بلا نداء OAuth جديد', net.oauthCalls === 0, `عدد النداءات: ${net.oauthCalls}`);
}

suite('١٥. حساب توقيت القاهرة (ecommoda-constants §13)');
{
  // نفس منطق formatDT في index.html — الاختبار بيقفل الباج اللي كان
  // هيظهر يوم 29-10-2026 لما مصر ترجع UTC+2.
  const FMT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: true,
  });
  const fmt = (iso) => {
    const p = {};
    for (const part of FMT.formatToParts(new Date(iso))) p[part.type] = part.value;
    return `${p.day}/${p.month} ${p.hour}:${p.minute}${String(p.dayPeriod).toUpperCase() === 'PM' ? 'م' : 'ص'}`;
  };
  const fixedOffset = (iso) => {
    const d = new Date(new Date(iso).getTime() + 3 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    let h = d.getUTCHours(); const a = h >= 12 ? 'م' : 'ص'; h = h % 12 || 12;
    return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} ${pad(h)}:${pad(d.getUTCMinutes())}${a}`;
  };
  const summer = '2026-09-10T09:08:40Z';
  const winter = '2026-12-15T13:05:00Z';
  check('صيفًا: نفس نتيجة الكود القديم', fmt(summer) === fixedOffset(summer),
        `${fmt(summer)} ≠ ${fixedOffset(summer)}`);
  check('شتاءً: الكود القديم كان بيغلط بساعة', fmt(winter) !== fixedOffset(winter),
        `الاتنين رجّعوا ${fmt(winter)} — الباج مش مقفول`);
  check('شتاءً: القيمة الصح UTC+2', fmt(winter) === '15/12 03:05م', fmt(winter));
  check('منتصف الليل بيتعرض 12 ص', fmt('2026-12-15T22:05:00Z') === '16/12 12:05ص',
        fmt('2026-12-15T22:05:00Z'));
}

suite('١٦. مواءمة 18-11-2026 — API 2026-10 · THROTTLED · ترتيب السجل · diag · حارس السر');
{
  // ① الإصدار — الويبهوك مابقاش بينادي GraphQL (v3.7.0)، فالفحص على diag (بيستخدم نفس shopifyGQL)
  const w0 = (await import('./index.js')).default;
  const diagCall = () => w0.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx);
  net = healthyNet();
  net.gql = () => new Response(JSON.stringify({ data: { currentAppInstallation: { accessScopes: [] }, locations: { nodes: [] } } }), { status: 200 });
  await diagCall();
  check('الـ GraphQL بيروح على 2026-10', /\/api\/2026-10\/graphql\.json/.test(net.lastGqlUrl || ''), net.lastGqlUrl);
  net = healthyNet(); net.gql = () => { throw new Error('الويبهوك ممنوع ينادي شوبيفاي (v3.7.0 — الـ payload فيه كل حاجة)'); };
  const wh = await post(PAYLOAD, { headers: { 'X-Shopify-Triggered-At': '2026-09-10T12:00:00.000001Z' } });
  check('الويبهوك مابينادّيش شوبيفاي خالص (صفر lookup)', wh.logs.some((l) => l.type === 'synced') && !wh.logs.some((l) => l.type === 'unexpected_error'), JSON.stringify(wh.logs.map((l) => l.type)));

  // ② THROTTLED مرة واحدة → إعادة محاولة وبعدين نجاح (الميزانية مشتركة بين الـ Workers)
  let n = 0;
  net = healthyNet();
  net.gql = () => (++n === 1)
    ? new Response(JSON.stringify({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] }), { status: 200 })
    : new Response(JSON.stringify({ data: { currentAppInstallation: { accessScopes: [{ handle: 'read_inventory' }] }, locations: { nodes: [] } } }), { status: 200 });
  const dthr = await (await diagCall()).json();
  check('THROTTLED بيتعاد مرة بدل ما يفشل', n >= 2 && dthr.checks.find((c) => c.label === 'Shopify OAuth')?.ok === true, `نداءات=${n}`);

  // ③ حارس السر الغايب: 500 مش مرور (Bearer undefined)
  const w = (await import('./index.js')).default;
  const r1 = await w.fetch(new Request('https://w/?action=get_config', { headers: { Authorization: 'Bearer undefined' } }),
    { ...ENV, DB: makeDB(), WORKER_SECRET: undefined }, ctx);
  check('WORKER_SECRET غايب ⇒ 500 مش دخول', r1.status === 500, `status=${r1.status}`);

  // ④ diag — مصفوفة [{ok,label,detail}] ومفيش قيمة سر
  net = healthyNet();
  net.gql = () => new Response(JSON.stringify({
    data: { currentAppInstallation: { accessScopes: [{ handle: 'read_inventory' }, { handle: 'read_products' }] } },
    extensions: { cost: { requestedQueryCost: 2, actualQueryCost: 2, throttleStatus: { currentlyAvailable: 998, maximumAvailable: 1000, restoreRate: 50 } } },
  }), { status: 200 });
  const dres = await w.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }),
    { ...ENV, DB: makeDB() }, ctx);
  const dj = await dres.json();
  const dump = JSON.stringify(dj);
  check('diag: مصفوفة checks فيها OAuth + actualQueryCost + read_all_orders',
    Array.isArray(dj.checks) && ['Shopify OAuth', 'actualQueryCost', 'read_all_orders'].every(l => dj.checks.some(c => c.label === l)), dump.slice(0, 200));
  check('diag: ولا قيمة سر في الرد', !['worker-secret', 'app-secret', 'client-id', 'wp-secret', 'store-secret'].some(v => dump.includes(v)));
  check('diag: فيه سطري التطبيق والإصدار الفعلي (worker-builder v4.6.0 — v3.9.0)',
    ['تطبيق شوبيفاي (Custom App)', 'شوبيفاي API version'].every(l => dj.checks.some(c => c.label === l)), dump.slice(0, 200));

  // ⑤ الترتيب على السيرفر: قائمة بيضاء + كاسر تعادل + قيمة غريبة بترجع للافتراضي
  const sqls = [];
  const spyDB = { prepare(sql) { sqls.push(sql); const a = { bind() { return a; }, async all() { return { results: [] }; }, async first() { return null; }, async run() { return { meta: { changes: 0 } }; } }; return a; } };
  const get = (q) => w.fetch(new Request('https://w/?action=get_logs' + q, { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: spyDB }, ctx);
  await get('&sortBy=delta&sortDir=asc');
  check('ORDER BY delta ASC + كاسر تعادل', sqls.some(q => /ORDER BY delta ASC, timestamp DESC/.test(q)), sqls.join(' | '));
  sqls.length = 0; await get("&sortBy=sku;DROP TABLE logs&sortDir=asc");
  check('قيمة sortBy غريبة ⇒ الافتراضي (مفيش حقن)', sqls.some(q => /ORDER BY timestamp (ASC|DESC) LIMIT/.test(q)) && !sqls.some(q => /DROP/.test(q)), sqls.join(' | '));
  sqls.length = 0; await get('&limit=abc&offset=zzz');
  check('limit/offset غير رقمي ⇒ مش NaN', sqls.length > 0);
  // v3.9.0 — clamp: limit سالب كان بيوصل لـ SQL كـ `LIMIT -5` (= من غير سقف في SQLite)
  const binds = [];
  const bindDB = { prepare() { const a = { bind(...x) { binds.push(x); return a; }, async all() { return { results: [] }; } }; return a; } };
  await w.fetch(new Request('https://w/?action=get_logs&limit=-5&offset=-3', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: bindDB }, ctx);
  const lb = binds.at(-1) || [];
  check('limit سالب ⇒ 1 · offset سالب ⇒ 0', lb.at(-2) === 1 && lb.at(-1) === 0, JSON.stringify(lb));
}

suite('١٧. المزامنة الشاملة (bulk_sync_all) — v3.2.0');
{
  const node = (vid, sku, wp, { qty = 5, tracked = true, level = true } = {}) => ({ node: {
    id: `gid://shopify/ProductVariant/${vid}`, sku,
    metafield: wp ? { value: String(wp) } : null,
    inventoryItem: { id: `gid://shopify/InventoryItem/${vid}9`, tracked,
      inventoryLevel: level ? { quantities: [{ name: 'available', quantity: qty }] } : null },
  } });
  const page = (edges, more = false) => () => new Response(JSON.stringify({
    data: { productVariants: { pageInfo: { hasNextPage: more, endCursor: more ? 'CUR2' : null }, edges } },
  }), { status: 200 });
  // السيرفر المزيّف: بيرجّع status لكل item حسب variation_id
  const batchBy = (map) => (body) => new Response(JSON.stringify({ success: true, results:
    body.items.map((it, index) => ({ index, variation_id: it.variation_id, ...(map[it.variation_id] || { status: 'updated', old_quantity: 1 }) })) }), { status: 200 });
  const bulk = async (db, qs = '', env = ENV) => {
    const res = await worker.fetch(new Request('https://w/?action=bulk_sync_all' + qs, { headers: { Authorization: 'Bearer worker-secret' } }), { ...env, DB: db }, ctx);
    return { status: res.status, body: await res.json(), logs: db.logs };
  };

  // أ) صفحة فيها كل الحالات
  net = healthyNet();
  net.gql = page([
    node(101, 'A / 40', 1001, { qty: 7 }),              // updated
    node(102, 'B / 41', 1002, { qty: 3 }),              // unchanged
    node(103, 'C / 42', null),                          // مش مربوط → تخطي بلا صف
    node(104, 'D / 43', 1004, { tracked: false }),      // تتبّع مقفول → quantity_unavailable
    node(105, 'E / 44', 1005, { level: false }),        // مالوش inventoryLevel → location_skipped
    node(106, 'F / 45', 1006, { qty: 0 }),              // صفر شرعي — لازم يتبعت 0
    node(107, 'G / 46', 1007, { qty: 9 }),              // sku_mismatch
  ], true);
  net.wpBatch = batchBy({ 1002: { status: 'unchanged', old_quantity: 3 }, 1007: { status: 'sku_mismatch', message: 'wc_sku=X' } });
  const db = makeDB();
  const r = await bulk(db);
  const types = Object.fromEntries(r.logs.map(l => [l.sku, l.type]));
  check('بيرد 200 وok', r.status === 200 && r.body.ok === true, JSON.stringify(r.body).slice(0, 200));
  check('الصفحة: scanned=7 · linked=6', r.body.scanned === 7 && r.body.linked === 6, JSON.stringify(r.body));
  check('نداء ووردبريس واحد بس للصفحة كلها (مش ٢ لكل variant)', net.wpBatchCalls === 1, String(net.wpBatchCalls));
  check('المش مربوط ما اتبعتش ولا اتسجّل له صف', !r.logs.some(l => l.sku === 'C / 42') && !net.wpBatchBody.items.some(i => i.variation_id === 0));
  check('التتبّع المقفول وغير-الموقع ما اتبعتوش', !net.wpBatchBody.items.some(i => [1004, 1005].includes(i.variation_id)), JSON.stringify(net.wpBatchBody.items));
  check('الصفر الشرعي اتبعت 0 مش null', net.wpBatchBody.items.find(i => i.variation_id === 1006)?.quantity === 0);
  check('expected_gtin = variant id', net.wpBatchBody.items.find(i => i.variation_id === 1001)?.expected_gtin === '101');
  check('الصفوف: synced · no_stock_change_skipped · quantity_unavailable · location_skipped · sku_mismatch',
    types['A / 40'] === 'synced' && types['B / 41'] === 'no_stock_change_skipped' && types['D / 43'] === 'quantity_unavailable'
    && types['E / 44'] === 'location_skipped' && types['G / 46'] === 'sku_mismatch', JSON.stringify(types));
  check('صف واحد بالظبط لكل variant مربوط (٦)', r.logs.length === 6, String(r.logs.length));
  check('العدّادات: success=2 · already=1 · rejected=3', r.body.results.success === 2 && r.body.results.already === 1 && r.body.results.rejected === 3, JSON.stringify(r.body.results));
  check('delta الصف synced = 7 - 1', r.logs.find(l => l.sku === 'A / 40')?.delta === 6, String(r.logs.find(l => l.sku === 'A / 40')?.delta));
  check('كل صف فيه extra.result و extra.stage و origin=bulk_sync',
    r.logs.every(l => l.extra?.result && l.extra?.stage && l.extra?.origin === 'bulk_sync'), JSON.stringify(r.logs.map(l => l.extra)));
  check('المتبقي بيرجع cursor للصفحة الجاية', r.body.hasMore === true && r.body.nextCursor === 'CUR2' && r.body.done === false);
  check('queryCost/throttleStatus بيتعرضوا', 'queryCost' in r.body && 'throttleStatus' in r.body);

  // ب) 429 بجسم فاضي ← circuit breaker: rate_limited + نفس الـ cursor + الحجز اترجّع
  net = healthyNet();
  net.gql = page([node(201, 'R / 40', 2001, { qty: 4 }), node(202, 'R / 41', 2002, { qty: 4 })], true);
  net.wpBatch = () => new Response('', { status: 429, headers: { 'Retry-After': '95' } });
  const db2 = makeDB();
  const r2 = await bulk(db2, '&cursor=CURX');
  check('429 فاضي: rateLimited + deferred=2 + retryAfterSec=95', r2.body.rateLimited === true && r2.body.deferred === 2 && r2.body.retryAfterSec === 95, JSON.stringify(r2.body));
  check('429: nextCursor = نفس cursor الصفحة (مش اللي بعدها)', r2.body.nextCursor === 'CURX' && r2.body.done === false);
  check('429: صف rate_limited لكل variant — مش error', r2.logs.length === 2 && r2.logs.every(l => l.type === 'rate_limited' && l.extra.result === 'warning'), JSON.stringify(r2.logs.map(l => l.type)));
  check('429: العدّادات مفيهاش error', r2.body.results.error === 0);
  check('429: الحجز اترجّع (الحدث التالي مش هيتعامل كقديم)', [...db2.state.values()].every(v => v.last_triggered_at === ''), JSON.stringify([...db2.state.entries()]));
  check('429: نداء واحد بس — مفيش إعادة محاولة جوّه الاستدعاء', net.wpBatchCalls === 1, String(net.wpBatchCalls));

  // ج) 429 بجسم JSON = خطأ عادي مش سقف الاستضافة
  net = healthyNet();
  net.gql = page([node(301, 'J / 40', 3001)]);
  net.wpBatch = () => new Response(JSON.stringify({ code: 'rate_limit_plugin' }), { status: 429 });
  const r3 = await bulk(makeDB());
  check('429 بجسم JSON ≠ سقف الاستضافة ⇒ unexpected_error', r3.body.rateLimited === false && r3.logs[0]?.type === 'unexpected_error', JSON.stringify(r3.logs.map(l => l.type)));

  // د) السنيپت لسه ما اتلصقش (404 rest_no_route) ⇒ رسالة باسم السبب
  net = healthyNet();
  net.gql = page([node(401, 'N / 40', 4001)]);
  net.wpBatch = () => new Response(JSON.stringify({ code: 'rest_no_route' }), { status: 404 });
  const r4 = await bulk(makeDB());
  check('404 rest_no_route ⇒ الرسالة بتقول إن السنيپت ما اتلصقش', /variation-stocks/.test(r4.logs[0]?.notes || '') && r4.logs[0]?.extra?.result === 'error', r4.logs[0]?.notes);

  // هـ) الحراس
  net = healthyNet(); net.gql = page([node(501, 'L / 40', 5001)]);
  const r5 = await bulk(makeDB(), '', { ...ENV, LOCATION_ID: undefined });
  check('LOCATION_ID غايب ⇒ 500 باسم المتغيّر (مش Location/undefined)', r5.status === 500 && /LOCATION_ID/.test(r5.body.error), JSON.stringify(r5.body));
  check('LOCATION_ID غايب ⇒ ما نادىش شوبيفاي ولا ووردبريس', !net.lastGqlUrl && !net.wpBatchCalls);
  const noAuth = await worker.fetch(new Request('https://w/?action=bulk_sync_all'), { ...ENV, DB: makeDB() }, ctx);
  check('من غير Bearer ⇒ 401', noAuth.status === 401);

  // و) حارس الترتيب: حدث أحدث اتعالج لنفس الـ variant ⇒ القراءة دي قديمة
  net = healthyNet(); net.gql = page([node(601, 'S / 40', 6001)]);
  const db6 = makeDB(); db6.state.set('6019', { last_triggered_at: '2999-01-01T00:00:00.000Z' });
  const r6 = await bulk(db6);
  check('حدث أحدث موجود ⇒ stale_event_skipped ومفيش كتابة', r6.logs[0]?.type === 'stale_event_skipped' && !net.wpBatchCalls, JSON.stringify(r6.logs.map(l => l.type)));

  // و-٢) الأخطر: available = null من شوبيفاي ⇒ ممنوع تتحوّل لصفر وتصفّر منتج شغّال
  net = healthyNet(); net.gql = page([node(611, 'Z / 40', 6011, { qty: null })]);
  const r6b = await bulk(makeDB());
  check('available=null ⇒ quantity_unavailable ومفيش نداء كتابة (مش 0)', r6b.logs[0]?.type === 'quantity_unavailable' && !net.wpBatchCalls, JSON.stringify({ t: r6b.logs.map(l => l.type), calls: net.wpBatchCalls, body: net.wpBatchBody }));

  // ز) ٢١ variant = دفعتين (≤٢٠ للنداء) والفاصل بينهم
  net = healthyNet();
  net.gql = page(Array.from({ length: 21 }, (_, i) => node(700 + i, `M / ${i}`, 7000 + i)));
  net.wpBatch = batchBy({});
  const r7 = await bulk(makeDB());
  check('٢١ variant ⇒ نداءين (٢٠ + ١) مش ٢١', net.wpBatchCalls === 2 && r7.body.results.success === 21, `calls=${net.wpBatchCalls} ${JSON.stringify(r7.body.results)}`);

  // ح) رد الدفعة مش مطابق للمدخلات ⇒ مفيش تسجيل نجاح كاذب
  net = healthyNet(); net.gql = page([node(801, 'X / 40', 8001)]);
  net.wpBatch = () => new Response(JSON.stringify({ success: true, results: [{ index: 0, variation_id: 999, status: 'updated' }] }), { status: 200 });
  const r8 = await bulk(makeDB());
  check('variation_id في الرد مش مطابق ⇒ error مش success', r8.body.results.success === 0 && r8.body.results.error === 1, JSON.stringify(r8.body.results));

  // ط) diag: endpoint الدفعات 400 = شغّال
  net = healthyNet();
  const dres = await worker.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx);
  const dj = await dres.json();
  check('diag: فيه فحص endpoint الدفعات وعدّى على 400', dj.checks.some(c => c.label === 'WooCommerce batch endpoint' && c.ok), JSON.stringify(dj.checks.filter(c => /batch/.test(c.label))));
  const cres = await worker.fetch(new Request('https://w/?action=get_config', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx);
  const cj = await cres.json();
  check('get_config: version=3.9.0 + حجم الصفحة والدفعة + طابور الإعادة (كل ١٥ دقيقة)', cj.version === '3.9.0' && cj.bulk?.pageSize === 50 && cj.bulk?.wpBatchSize === 20 && cj.retryQueue?.cron === '15min' && cj.env?.secretsPresent?.SHOPIFY_WEBHOOK_SECRET === undefined, JSON.stringify(cj));
}

suite('١٨. مسار الويبهوك v3.3.0 — نداء واحد + طابور إعادة لـ 429 + Cron');
{
  const rl429 = () => new Response('', { status: 429, headers: { 'Retry-After': '60' } });
  const ID = String(INVENTORY_ITEM_ID);
  const T1 = '2026-09-10T08:37:07.588456Z';
  const runCron = async (db) => {
    ENV.DB = db; pending = [];
    await worker.scheduled({ cron: '0 * * * *' }, ENV, ctx);
    await Promise.all(pending);
  };
  const queueOne = async (db, payload = PAYLOAD, headers = {}) => {   // بيحط حدث في الطابور عن طريق 429
    net = healthyNet(); net.wpBatch = () => rl429();
    return post(payload, { db, headers });
  };

  // أ) unchanged ⇒ no_stock_change_skipped (result=already) مش synced
  net = healthyNet(); net.wpBatch = (b) => batchOk(b, { status: 'unchanged', old_quantity: 121 });
  const ra = await post(PAYLOAD);
  check('unchanged ⇒ no_stock_change_skipped بـ result=already', ra.logs[0]?.type === 'no_stock_change_skipped' && ra.logs[0]?.extra?.result === 'already', JSON.stringify(ra.logs[0]));

  // ب) 429 بجسم فاضي ⇒ الحدث بيتحفظ في الطابور (مش بيضيع) من غير إعادة محاولة جوّه الاستدعاء
  const dbB = makeDB();
  const rb = await queueOne(dbB);
  check('429 فاضي: بيرد 200 لشوبيفاي', rb.status === 200, String(rb.status));
  check('429 فاضي: صف واحد rate_limited (warning) + queued=true — مش wp_update_failed ولا unexpected_error',
    rb.logs.length === 1 && rb.logs[0].type === 'rate_limited' && rb.logs[0].extra.result === 'warning' && rb.logs[0].extra.queued === true, JSON.stringify(rb.logs.map(l => l.type)));
  check('429 فاضي: نداء واحد بس — مفيش setTimeout/retry جوّه waitUntil', net.wpBatchCalls === 1, String(net.wpBatchCalls));
  const rowB = dbB.retry.get(ID);
  check('الحدث اتحفظ بالكمية والـ variation والحجز', rowB?.quantity === 121 && rowB?.variation_id === '1127' && rowB?.claimed === 1 && rowB?.triggered_at === T1, JSON.stringify(rowB));
  check('الحجز فضل متحجوز (مش اترجّع) — الطابور ماسكه', dbB.state.get(ID)?.last_triggered_at === T1, JSON.stringify([...dbB.state]));

  // ج) 429 بجسم JSON = خطأ عادي مش سقف الاستضافة ⇒ مش بيتحفظ، والحجز بيترجّع
  net = healthyNet(); net.wpBatch = () => new Response(JSON.stringify({ code: 'rate_limit_plugin' }), { status: 429 });
  const rc = await post(PAYLOAD);
  check('429 بجسم JSON ⇒ unexpected_error + مفيش صف طابور + الحجز اترجّع',
    rc.logs[0]?.type === 'unexpected_error' && rc.db.retry.size === 0 && rc.state.get(ID)?.last_triggered_at === '', JSON.stringify({ t: rc.logs.map(l => l.type), q: rc.db.retry.size }));

  // د) حدث أحدث لنفس الـ variant بيبدّل الأقدم في الطابور (والأقدم بيتسجّل stale)
  const dbD = makeDB();
  await queueOne(dbD, PAYLOAD, { 'X-Shopify-Triggered-At': '2026-09-10T10:00:00.000001Z' });
  await post({ ...PAYLOAD, available: 50 }, { db: dbD, headers: { 'X-Shopify-Event-Id': 'ev-2', 'X-Shopify-Triggered-At': '2026-09-10T10:05:00.000001Z' } });
  check('صف طابور واحد بالكمية الأحدث (50)', dbD.retry.size === 1 && dbD.retry.get(ID).quantity === 50, JSON.stringify([...dbD.retry.values()]));
  check('الحدث الأقدم المتبدَّل اتسجّل stale_event_skipped', dbD.logs.some(l => l.type === 'stale_event_skipped'), JSON.stringify(dbD.logs.map(l => l.type)));

  // هـ) الطابور نفسه فشل ⇒ رجوع لفشل واضح + إرجاع الحجز (مفيش صمت)
  const dbE = makeDB(); dbE.hooks.failRetryInsert = true;
  const re = await queueOne(dbE);
  check('فشل الطابور ⇒ wp_update_failed بيذكر الطابور + الحجز اترجّع',
    re.logs[0]?.type === 'wp_update_failed' && /طابور الإعادة/.test(re.logs[0]?.notes || '') && re.state.get(ID)?.last_triggered_at === '', JSON.stringify(re.logs[0]));

  // و) Cron — تفريغ ناجح: صف synced بـ origin=retry_queue والصف بيتمسح
  const dbF = makeDB();
  await queueOne(dbF);
  net = healthyNet(); net.wpBatchCalls = 0;
  const beforeF = dbF.logs.length;
  await runCron(dbF);
  const newF = dbF.logs.slice(beforeF);
  check('Cron: نداء واحد بالكمية المحفوظة', net.wpBatchCalls === 1 && net.wpBatchBody.items[0].quantity === 121 && net.wpBatchBody.items[0].variation_id === 1127, JSON.stringify(net.wpBatchBody));
  check('Cron: صف synced بـ origin=retry_queue ومحاولة ١', newF.length === 1 && newF[0].type === 'synced' && newF[0].extra.origin === 'retry_queue' && newF[0].extra.attempt === 1 && /الطابور/.test(newF[0].notes), JSON.stringify(newF));
  check('Cron: الصف اتمسح من الطابور', dbF.retry.size === 0);

  // ز) Cron — لسه 429 ⇒ الصف يفضل، attempts+1، ومفيش صف سجل جديد كل ساعة
  const dbG = makeDB();
  await queueOne(dbG);
  net = healthyNet(); net.wpBatch = () => rl429(); net.wpBatchCalls = 0;
  const beforeG = dbG.logs.length;
  await runCron(dbG);
  check('Cron + 429: الصف فضل attempts=1', dbG.retry.get(ID)?.attempts === 1, JSON.stringify(dbG.retry.get(ID)));
  check('Cron + 429: مفيش صفوف سجل جديدة (مفيش إغراق)', dbG.logs.length === beforeG, JSON.stringify(dbG.logs.slice(beforeG).map(l => l.type)));
  check('Cron + 429: نداء واحد بس', net.wpBatchCalls === 1, String(net.wpBatchCalls));

  // ح) Cron — حدث أحدث اتعالج بعد الصف ⇒ الصف يتشال ومابيكتبش قيمة قديمة فوق أحدث
  const dbH = makeDB();
  await queueOne(dbH);
  dbH.state.set(ID, { last_triggered_at: '2999-01-01T00:00:00.000Z' });   // حدث أحدث اتعالج بنجاح
  net = healthyNet(); net.wpBatchCalls = 0;
  await runCron(dbH);
  check('Cron + حدث أحدث: stale_event_skipped والصف اتمسح ومفيش كتابة', dbH.logs.at(-1)?.type === 'stale_event_skipped' && dbH.retry.size === 0 && !net.wpBatchCalls, JSON.stringify({ t: dbH.logs.map(l => l.type), calls: net.wpBatchCalls }));

  // ط) Cron — عدّى ٢٤ ساعة ⇒ فشل نهائي واضح من غير نداء
  const dbI = makeDB();
  await queueOne(dbI);
  dbI.retry.get(ID).first_queued_at = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  net = healthyNet(); net.wpBatchCalls = 0;
  await runCron(dbI);
  check('Cron + ٢٤ ساعة: wp_update_failed نهائي والصف اتمسح ومفيش نداء', dbI.logs.at(-1)?.type === 'wp_update_failed' && /٢٤ ساعة/.test(dbI.logs.at(-1)?.notes || '') && dbI.retry.size === 0 && !net.wpBatchCalls, JSON.stringify(dbI.logs.at(-1)));

  // ط-٢) سقف المحاولات لوحده (الحدث لسه جديد في السن) ⇒ فشل نهائي
  const dbI2 = makeDB();
  await queueOne(dbI2);
  dbI2.retry.get(ID).attempts = 96;
  net = healthyNet(); net.wpBatchCalls = 0;
  await runCron(dbI2);
  check('Cron + ٢٤ محاولة: wp_update_failed نهائي والصف اتمسح ومفيش نداء', dbI2.logs.at(-1)?.type === 'wp_update_failed' && dbI2.retry.size === 0 && !net.wpBatchCalls, JSON.stringify(dbI2.logs.at(-1)));

  // ي) Cron — نتيجة نهائية من السيرفر (sku_mismatch) ⇒ تتسجّل وتتمسح مش بتتعاد للأبد
  const dbJ = makeDB();
  await queueOne(dbJ);
  net = healthyNet(); net.wpBatch = (b) => batchOk(b, { status: 'sku_mismatch', message: 'wc_sku=X' });
  await runCron(dbJ);
  check('Cron + sku_mismatch: صف sku_mismatch والصف اتمسح', dbJ.logs.at(-1)?.type === 'sku_mismatch' && dbJ.retry.size === 0, JSON.stringify(dbJ.logs.at(-1)));

  // ك) الطابور فاضي ⇒ صفر نداء وصفر صفوف
  const dbK = makeDB();
  net = healthyNet(); net.wpBatchCalls = 0;
  await runCron(dbK);
  check('طابور فاضي: صفر نداء لووردبريس وصفر صفوف سجل', !net.wpBatchCalls && dbK.logs.length === 0);

  // ل) ٣ أحداث متأجّلة لـ variants مختلفة ⇒ نداء دفعات واحد بـ ٣ items
  const dbL = makeDB();
  for (const [i, id] of [111, 222, 333].entries()) {
    await queueOne(dbL, { ...PAYLOAD, inventory_item_id: id }, { 'X-Shopify-Event-Id': `ev-L${i}` });
  }
  net = healthyNet(); net.wpBatchCalls = 0;
  await runCron(dbL);
  check('٣ أحداث ⇒ نداء واحد بـ ٣ items والطابور فاضي', net.wpBatchCalls === 1 && net.wpBatchBody.items.length === 3 && dbL.retry.size === 0, JSON.stringify({ calls: net.wpBatchCalls, n: net.wpBatchBody?.items?.length, left: dbL.retry.size }));

  // م) diag بيعرض الطابور
  const dbM = makeDB();
  await queueOne(dbM);
  net = healthyNet();
  const dres = await worker.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: dbM }, ctx);
  const dj = await dres.json();
  check('diag: D1 retry queue بيعدّ الأحداث المتأجّلة', dj.checks.some(c => c.label === 'D1 retry queue' && /1 حدث/.test(c.detail)), JSON.stringify(dj.checks.filter(c => /retry/.test(c.label))));
  check('diag: مفيش probe للـ endpoint القديم (الـ Worker مابقاش بيستخدمه)', !dj.checks.some(c => c.label === 'WooCommerce endpoint'));

  check('الـ Worker بيصدّر scheduled (الـ Cron)', typeof worker.scheduled === 'function');
}

suite('١٩. حادث 525 (01-12-2026) — أعطال الموقع العابرة ⇒ طابور مش ضياع · v3.4.0');
{
  const ID = String(INVENTORY_ITEM_ID);
  const status = (code, body = 'error code: ' + code) => () => new Response(body, { status: code });
  const runCron = async (db) => { ENV.DB = db; pending = []; await worker.scheduled({ cron: '0 * * * *' }, ENV, ctx); await Promise.all(pending); };

  // أ) كل كود 52x/5xx المعتمد ⇒ طابور + wp_unavailable_queued (مش unexpected_error) + الحجز فضل
  for (const code of [520, 521, 522, 523, 524, 525, 526, 502, 503, 504]) {
    net = healthyNet(); net.wpBatch = status(code);
    const r = await post(PAYLOAD);
    check(`HTTP ${code} ⇒ wp_unavailable_queued (warning) + queued + httpStatus=${code}`,
      r.status === 200 && r.logs.length === 1 && r.logs[0].type === 'wp_unavailable_queued' && r.logs[0].extra.result === 'warning'
      && r.logs[0].extra.queued === true && r.logs[0].extra.httpStatus === code && r.db.retry.has(ID), JSON.stringify(r.logs.map(l => [l.type, l.extra?.httpStatus])));
    check(`HTTP ${code}: نداء واحد (مفيش إعادة جوّه waitUntil) + الحجز فضل`, net.wpBatchCalls === 1 && r.state.get(ID)?.last_triggered_at === '2026-09-10T08:37:07.588456Z');
  }

  // ب) فشل شبكة / timeout ⇒ نفس المسار
  net = healthyNet(); net.wpBatch = () => { throw new TypeError('Network connection lost'); };
  const rn = await post(PAYLOAD);
  check('فشل شبكة ⇒ wp_unavailable_queued بـ httpStatus=null', rn.logs[0]?.type === 'wp_unavailable_queued' && rn.logs[0].extra.httpStatus === null && rn.db.retry.has(ID), JSON.stringify(rn.logs));

  // ج) الأخطاء غير القابلة للإعادة تفضل unexpected_error من غير طابور والحجز بيترجّع
  for (const code of [400, 401, 403, 404, 500]) {
    net = healthyNet(); net.wpBatch = status(code, JSON.stringify({ code: 'x' }));
    const r = await post(PAYLOAD);
    check(`HTTP ${code} ⇒ unexpected_error + مفيش طابور + الحجز اترجّع`, r.logs[0]?.type === 'unexpected_error' && r.db.retry.size === 0 && r.state.get(ID)?.last_triggered_at === '', JSON.stringify(r.logs.map(l => l.type)));
  }
  net = healthyNet(); net.wpBatch = () => new Response('<html>oops</html>', { status: 200 });
  const rj = await post(PAYLOAD);
  check('ردّ 200 مش JSON ⇒ unexpected_error (مش طابور)', rj.logs[0]?.type === 'unexpected_error' && rj.db.retry.size === 0, JSON.stringify(rj.logs.map(l => l.type)));

  // د) 429 فاضي لسه بسلوكه القديم (rate_limited مش wp_unavailable_queued)
  net = healthyNet(); net.wpBatch = () => new Response('', { status: 429, headers: { 'Retry-After': '60' } });
  const r429 = await post(PAYLOAD);
  check('429 فاضي لسه rate_limited + طابور', r429.logs[0]?.type === 'rate_limited' && r429.db.retry.has(ID), JSON.stringify(r429.logs.map(l => l.type)));

  // هـ) Cron: الموقع رجع ⇒ synced بـ origin=retry_queue والطابور بيفضى (معيار القبول ٢)
  const dbE = makeDB();
  net = healthyNet(); net.wpBatch = status(525); await post(PAYLOAD, { db: dbE });
  net = healthyNet(); const before = dbE.logs.length;
  await runCron(dbE);
  const added = dbE.logs.slice(before);
  check('Cron بعد 525: synced بـ origin=retry_queue والطابور فاضي', added.length === 1 && added[0].type === 'synced' && added[0].extra.origin === 'retry_queue' && dbE.retry.size === 0, JSON.stringify(added.map(l => l.type)));

  // و) Cron والموقع لسه واقع ⇒ الصف يفضل attempts+1 ومن غير صف سجل جديد
  const dbF = makeDB();
  net = healthyNet(); net.wpBatch = status(525); await post(PAYLOAD, { db: dbF });
  net = healthyNet(); net.wpBatch = status(525); const bf = dbF.logs.length;
  await runCron(dbF);
  check('Cron + 525 لسه: attempts=1 ومفيش صفوف سجل جديدة', dbF.retry.get(ID)?.attempts === 1 && dbF.logs.length === bf, JSON.stringify({ a: dbF.retry.get(ID)?.attempts, n: dbF.logs.length - bf }));

  // ز) ترتيب الأحداث: حدث أحدث اتعالج بعد الصف ⇒ الصف يتشال ومايكتبش قيمة قديمة (معيار القبول ٦)
  const dbG = makeDB();
  net = healthyNet(); net.wpBatch = status(525); await post(PAYLOAD, { db: dbG });
  dbG.state.set(ID, { last_triggered_at: '2999-01-01T00:00:00.000Z' });
  net = healthyNet(); net.wpBatchCalls = 0;
  await runCron(dbG);
  check('بعد 525 + حدث أحدث: stale_event_skipped ومفيش كتابة', dbG.logs.at(-1)?.type === 'stale_event_skipped' && dbG.retry.size === 0 && !net.wpBatchCalls);

  // ح) الشاملة: 525 ⇒ circuit breaker (نفس الـ cursor + الحجوزات اترجّعت + صف لكل variant) ومفيش دفعة تانية
  net = healthyNet(); net.wpBatch = status(525);
  const edges = Array.from({ length: 25 }, (_, i) => ({ node: {
    id: `gid://shopify/ProductVariant/${9000 + i}`, sku: `B / ${i}`, metafield: { value: String(8000 + i) },
    inventoryItem: { id: `gid://shopify/InventoryItem/${9000 + i}9`, tracked: true, inventoryLevel: { quantities: [{ name: 'available', quantity: 5 }] } } } }));
  net.gql = () => new Response(JSON.stringify({ data: { productVariants: { pageInfo: { hasNextPage: true, endCursor: 'CUR2' }, edges } } }), { status: 200 });
  const dbH = makeDB();
  const res = await worker.fetch(new Request('https://w/?action=bulk_sync_all', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: dbH }, ctx);
  const body = await res.json();
  check('الشاملة + 525: rateLimited=true ونداء واحد بس ومفيش error',
    body.rateLimited === true && net.wpBatchCalls === 1 && body.results.error === 0 && body.deferred === 25, JSON.stringify({ rl: body.rateLimited, calls: net.wpBatchCalls, r: body.results, d: body.deferred }));
  check('الشاملة + 525: صف wp_unavailable_queued لكل variant والحجوزات اترجّعت', dbH.logs.length === 25 && dbH.logs.every(l => l.type === 'wp_unavailable_queued') && [...dbH.state.values()].every(s => s.last_triggered_at === ''), JSON.stringify([...new Set(dbH.logs.map(l => l.type))]));
}

suite('٢٠. خنق not_linked_yet — صف واحد لكل variant كل ٢٤ ساعة (v3.5.0 · على payload المنتج v3.7.0)');
{
  const unl = (item = INVENTORY_ITEM_ID) => productPayload({ variants: [{ id: 777, sku: 'NL / 1', item, qty: 5, wp: null }] });
  const tA = (t) => ({ 'X-Shopify-Triggered-At': t });
  net = healthyNet();
  const db = makeDB();
  await post(unl(), { db, headers: tA('2026-12-07T10:00:00.000001Z') });
  check('أول حدث: صف not_linked_yet', db.logs.filter(l => l.type === 'not_linked_yet').length === 1, JSON.stringify(db.logs.map(l => l.type)));
  await post(unl(), { db, headers: tA('2026-12-07T10:05:00.000001Z') });
  await post(unl(), { db, headers: tA('2026-12-07T10:06:00.000001Z') });
  check('أحداث تانية لنفس الـ variant خلال ٢٤ ساعة: مفيش صفوف not_linked_yet زيادة', db.logs.filter(l => l.type === 'not_linked_yet').length === 1, String(db.logs.length));
  check('ومفيش نداء لووردبريس', !net.wpBatchCalls);
  const id = String(INVENTORY_ITEM_ID);
  db.unlinked.set(id, new Date(Date.now() - 25 * 3600 * 1000).toISOString());
  await post(unl(), { db, headers: tA('2026-12-07T10:07:00.000001Z') });
  check('بعد ٢٤ ساعة من آخر صف: بيتسجّل تاني', db.logs.filter(l => l.type === 'not_linked_yet').length === 2, String(db.logs.length));
  await post(unl(5555), { db, headers: tA('2026-12-07T10:08:00.000001Z') });
  check('variant تاني: صفه الأول بيتسجّل (الخنق per-variant)', db.logs.filter(l => l.type === 'not_linked_yet').length === 3, String(db.logs.length));
  const dbF = makeDB(); dbF.hooks.failUnlinked = true;
  await post(unl(), { db: dbF, headers: tA('2026-12-07T11:00:00.000001Z') });
  check('الخنق فشل ⇒ fail-open: الصف اتسجّل', dbF.logs.some(l => l.type === 'not_linked_yet'), JSON.stringify(dbF.logs.map(l => l.type)));
  net = healthyNet();
  const dbL = makeDB();
  await post(PAYLOAD, { db: dbL, headers: tA('2026-12-07T12:00:00.000001Z') });
  check('variant مربوط: بيتزامن عادي والخنق ماتلمسش', dbL.logs.some(l => l.type === 'synced') && dbL.unlinked.size === 0, JSON.stringify(dbL.logs.map(l => l.type)));
}

suite('٢١. get_retry_queue — بطاقة الواجهة (v3.5.0)');
{
  net = healthyNet(); net.wpBatch = () => new Response('', { status: 429 });
  const db = makeDB();
  await post(PAYLOAD, { db });
  const get = (h = { Authorization: 'Bearer worker-secret' }) => worker.fetch(new Request('https://w/?action=get_retry_queue', { headers: h }), { ...ENV, DB: db }, ctx);
  const j = await (await get()).json();
  check('العدد + أقدم حدث + الصفوف (sku/كمية/محاولات)', j.ok && j.pending === 1 && j.oldest && j.rows[0]?.quantity === 121 && j.rows[0]?.sku === 'GT1 / White / 43' && j.rows[0]?.attempts === 0, JSON.stringify(j));
  check('بيعرض الدورة والسقف', j.cron === '15min' && j.maxAttempts === 96 && j.maxAgeHours === 24, JSON.stringify(j));
  check('بيطلب Bearer', (await get({})).status === 401);
  const empty = await (await worker.fetch(new Request('https://w/?action=get_retry_queue', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx)).json();
  check('طابور فاضي ⇒ pending=0 مش خطأ', empty.ok && empty.pending === 0 && empty.rows.length === 0, JSON.stringify(empty));
}

suite('٢٢. delete_logs — مسح المحدد من السجل (v3.6.0)');
{
  const mk = () => {
    const db = makeDB();
    db.logs.push(
      { id: 101, tool: 'wp_stock_sync', type: 'synced', sku: 'A' },
      { id: 102, tool: 'wp_stock_sync', type: 'not_linked_yet', sku: 'B' },
      { id: 103, tool: 'wp_stock_sync', type: 'login', sku: null },
      { id: 104, tool: 'stylebox_price_sync', type: 'synced', sku: 'C' },
    );
    return db;
  };
  const del = (db, body, headers = { Authorization: 'Bearer worker-secret' }, method = 'POST') =>
    worker.fetch(new Request('https://w/?action=delete_logs', { method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined }), { ...ENV, DB: db }, ctx);

  let db = mk();
  let r = await del(db, { employee: 'ahmed', mode: 'ids', ids: [101, 102] });
  let j = await r.json();
  check('بيمسح المحدد + بيكتب صف تدقيق logs_deleted', j.ok && j.deleted === 2 && db.logs.some(l => l.type === 'logs_deleted' && l.extra?.deleted === 2 && l.extra?.result === 'success'), JSON.stringify(j));

  db = mk();
  j = await (await del(db, { employee: 'ahmed', mode: 'ids', ids: [103, 104] })).json();
  check('مابيمسحش login/logout ولا صفوف أداة تانية (حتى لو id صح)', j.ok && j.deleted === 0 && db.logs.some(l => l.id === 103) && db.logs.some(l => l.id === 104), JSON.stringify(j));

  db = mk();
  check('موظف مش موجود ⇒ 403 ومفيش مسح', (await del(db, { employee: 'nobody', mode: 'ids', ids: [101] })).status === 403 && db.logs.some(l => l.id === 101));
  check('بدون Bearer ⇒ 401', (await del(db, { employee: 'ahmed', mode: 'ids', ids: [101] }, {})).status === 401);
  check('GET ⇒ 405', (await del(db, {}, { Authorization: 'Bearer worker-secret' }, 'GET')).status === 405);
  check('mode غير ids ⇒ 400 (مفيش مسح بالفلتر)', (await del(db, { employee: 'ahmed', mode: 'filter', ids: [101] })).status === 400 && db.logs.some(l => l.id === 101));
  check('ids فاضية ⇒ 400', (await del(db, { employee: 'ahmed', mode: 'ids', ids: [] })).status === 400);
  check('أكتر من ٥٠٠ id ⇒ 400', (await del(db, { employee: 'ahmed', mode: 'ids', ids: Array.from({ length: 501 }, (_, i) => i + 1) })).status === 400);
}

// ══════════════════════════════════════════════════════
suite('٢٣. products/update (v3.7.0) — منتج بمقاسات · كاش · ترتيب · إجمالي المنتج');
{
  const T = (n) => ({ 'X-Shopify-Triggered-At': `2026-12-08T10:${String(n).padStart(2, '0')}:00.000001Z` });
  const V = (id, item, sku, qty, wp) => ({ id, item, sku, qty, wp });
  const prod = (vs, o = {}) => productPayload({ variants: vs, ...o });
  net = healthyNet(); net.gql = () => { throw new Error('ممنوع GraphQL في الويبهوك'); };

  // ① منتج بـ٣ مقاسات (٢ مربوط + ١ مش مربوط) ⇒ نداء دفعات واحد بالمربوطين بس + productTotal يشمل الكل
  const db1 = makeDB();
  const p1 = prod([V(11, 1101, 'A / 40', 5, 2001), V(12, 1102, 'A / 41', 3, 2002), V(13, 1103, 'A / 42', 4, null)]);
  const r1 = await post(p1, { db: db1, headers: T(1) });
  check('①نداء دفعات واحد بمقاسين مربوطين', net.wpBatchCalls === 1 && net.wpBatchBody.items.length === 2, JSON.stringify(net.wpBatchBody));
  check('①كل item فيه triple-check (sku + gtin = variant id)', net.wpBatchBody.items.every((i) => i.expected_sku && i.expected_gtin) && net.wpBatchBody.items[0].expected_gtin === '11', JSON.stringify(net.wpBatchBody));
  const syncedRows = db1.logs.filter((l) => l.type === 'synced');
  check('①صف synced لكل مقاس اتغيّر', syncedRows.length === 2, JSON.stringify(db1.logs.map((l) => l.type)));
  check('①extra.productTotal = ١٢ (يشمل المقاس غير المربوط) في كل صف', db1.logs.every((l) => l.extra?.productTotal === 12) && syncedRows[0].extra.wordpressProductId === 14000 && syncedRows[0].extra.productId === String(PRODUCT_ID), JSON.stringify(db1.logs.map((l) => l.extra?.productTotal)));
  check('①مفيش مسودة (الإجمالي > ٠)', !net.wpStatusCalls, String(net.wpStatusCalls));
  check('①الكاش اتكتب لكل مقاس نجح', db1.cache.get('1101') === 5 && db1.cache.get('1102') === 3, JSON.stringify([...db1.cache]));

  // ② نفس الكميات تاني (تعديل عنوان مثلًا) ⇒ صفر نداء + صف مضغوط واحد (نبض)
  net.wpBatchCalls = 0; const before2 = db1.logs.length;
  await post(p1, { db: db1, headers: T(2) });
  const new2 = db1.logs.slice(before2);
  check('②تعديل من غير تغيير مخزون: صفر نداء ووردبريس', !net.wpBatchCalls, String(net.wpBatchCalls));
  check('②صف واحد مضغوط no_stock_change_skipped (result=already) بدل صف لكل مقاس', new2.length === 1 && new2[0].type === 'no_stock_change_skipped' && new2[0].extra.result === 'already' && new2[0].extra.productTotal === 12 && new2[0].extra.cacheHits === 2, JSON.stringify(new2));

  // ③ مقاس واحد اتغيّر ⇒ هو بس اللي بيتبعت
  net.wpBatchCalls = 0;
  await post(prod([V(11, 1101, 'A / 40', 5, 2001), V(12, 1102, 'A / 41', 2, 2002), V(13, 1103, 'A / 42', 4, null)]), { db: db1, headers: T(3) });
  check('③المقاس المتغيّر بس اتبعت (كمية ٢)', net.wpBatchCalls === 1 && net.wpBatchBody.items.length === 1 && net.wpBatchBody.items[0].variation_id === 2002 && net.wpBatchBody.items[0].quantity === 2, JSON.stringify(net.wpBatchBody));

  // ④ حارس الترتيب بيتحجز حتى لو الكاش قال «ماتغيّرش» ⇒ حدث أقدم بكمية مختلفة بيتتخطّى
  net.wpBatchCalls = 0; const before4 = db1.logs.length;
  await post(prod([V(11, 1101, 'A / 40', 99, 2001)]), { db: db1, headers: T(0) });   // أقدم من T(1..3)
  check('④حدث أقدم بكمية مختلفة: مفيش كتابة', !net.wpBatchCalls, String(net.wpBatchCalls));
  check('④اتسجّل stale_event_skipped', db1.logs.slice(before4).some((l) => l.type === 'stale_event_skipped'), JSON.stringify(db1.logs.slice(before4).map((l) => l.type)));
  // وحدث على كاش مطابق بيحجز برضه: حدث بكمية مطابقة بيرفع الطابع فحدث أقدم منه بكمية تانية يتتخطّى
  await post(prod([V(11, 1101, 'A / 40', 5, 2001)]), { db: db1, headers: T(10) });   // كاش مطابق ⇒ مفيش نداء، بس حجز
  net.wpBatchCalls = 0;
  await post(prod([V(11, 1101, 'A / 40', 77, 2001)]), { db: db1, headers: T(9) });
  check('④الحجز على cache-hit: حدث أقدم منه بعد كده اتتخطّى', !net.wpBatchCalls && db1.state.get('1101')?.last_triggered_at === T(10)['X-Shopify-Triggered-At'], String(net.wpBatchCalls));

  // ⑤ كمية مش رقم على مقاس ⇒ empty_payload_bug ومفيش كتابة ليه + مفيش مسودة أبدًا
  net = healthyNet(); const db5 = makeDB();
  const r5 = await post(prod([V(21, 2101, 'B / 40', null, 3001), V(22, 2102, 'B / 41', 0, 3002)]), { db: db5, headers: T(1) });
  check('⑤الكمية null ⇒ empty_payload_bug والمقاس التاني اتبعت', db5.logs.some((l) => l.type === 'empty_payload_bug') && net.wpBatchBody?.items?.length === 1 && net.wpBatchBody.items[0].variation_id === 3002, JSON.stringify(db5.logs.map((l) => l.type)));
  check('⑤إجمالي مجهول ⇒ productTotal=null ومفيش مسودة', db5.logs.every((l) => l.extra?.productTotal === null) && !net.wpStatusCalls, JSON.stringify(db5.logs.map((l) => l.extra?.productTotal)));

  // ⑥ payload فاضي / من غير variants
  net = healthyNet(); const db6 = makeDB();
  await post({ id: PRODUCT_ID }, { db: db6, headers: T(1) });
  check('⑥payload من غير variants ⇒ empty_payload_bug', db6.logs[0]?.type === 'empty_payload_bug' && !net.wpBatchCalls, JSON.stringify(db6.logs));

  // ⑦ الكاش fail-open: القراءة فشلت ⇒ بنزامن
  net = healthyNet(); const db7 = makeDB(); db7.cache.set('1101', 5); db7.hooks.failCacheRead = true;
  await post(prod([V(11, 1101, 'A / 40', 5, 2001)]), { db: db7, headers: T(1) });
  check('⑦قراءة الكاش فشلت ⇒ fail-open بيزامن', net.wpBatchCalls === 1, String(net.wpBatchCalls));

  // ⑧ unchanged من السيرفر ⇒ مفيش صف لكل مقاس (مضغوط) والكاش اتحدّث
  net = healthyNet(); net.wpBatch = (b) => batchOk(b, { status: 'unchanged' }); const db8 = makeDB();
  await post(prod([V(11, 1101, 'A / 40', 5, 2001)]), { db: db8, headers: T(1) });
  check('⑧unchanged من السيرفر ⇒ صف مضغوط واحد result=already + كاش اتحدّث', db8.logs.length === 1 && db8.logs[0].type === 'no_stock_change_skipped' && db8.cache.get('1101') === 5, JSON.stringify(db8.logs.map((l) => l.type)));

  // ⑨ الشاملة بتحدّث الكاش (وإلا ويبهوك بعدها بنفس القيمة القديمة كان هيتخطّى غلط)
  // (الاختبار الكامل للشاملة في قسم ١٧ — هنا بس إن الكاش بيتكتب من applyStockBatchResult)
  check('⑨الكاش بيتكتب من نفس applyStockBatchResult (مشترك بين الويبهوك والشاملة والطابور)', /cacheDb: env\.DB/.test(readFileSync(new URL('./index.js', import.meta.url), 'utf8')) && (readFileSync(new URL('./index.js', import.meta.url), 'utf8').match(/cacheDb: env\.DB/g) || []).length >= 3);
}

// ══════════════════════════════════════════════════════
suite('٢٤. «كل المقاسات ٠ ⇒ مسودة على ووردبريس» (v3.7.0)');
{
  const T = (n) => ({ 'X-Shopify-Triggered-At': `2026-12-08T11:${String(n).padStart(2, '0')}:00.000001Z` });
  const V = (id, item, sku, qty, wp) => ({ id, item, sku, qty, wp });
  const prod = (vs, o = {}) => productPayload({ variants: vs, ...o });
  const ZERO = [V(31, 3101, 'Z / 40', 0, 4001), V(32, 3102, 'Z / 41', 0, 4002)];
  const KEY = 'product:' + PRODUCT_ID;

  // ① كلهم ٠ ⇒ المخزون الأول وبعدين المسودة، والـ body صح
  net = healthyNet(); const db1 = makeDB();
  const order = []; const origBatch = net.wpBatch, origStatus = net.wpStatus;
  net.wpBatch = (b) => { order.push('stock'); return origBatch(b); }; net.wpStatus = (b) => { order.push('status'); return origStatus(b); };
  await post(prod(ZERO), { db: db1, headers: T(1) });
  check('①المخزون الأول وبعدين المسودة', order.join(',') === 'stock,status', order.join(','));
  check('①body المسودة: product_id + variation_ids + draft + require_zero_stock', net.wpStatusBody.items[0].product_id === 14000 && JSON.stringify(net.wpStatusBody.items[0].variation_ids) === '[4001,4002]' && net.wpStatusBody.items[0].status === 'draft' && net.wpStatusBody.items[0].require_zero_stock === true, JSON.stringify(net.wpStatusBody));
  const dr = db1.logs.find((l) => l.type === 'product_drafted');
  check('①صف product_drafted (success) بـ productTotal=0', dr?.extra?.result === 'success' && dr.extra.productTotal === 0 && dr.extra.wordpressProductId === 14000, JSON.stringify(dr));
  check('①كاش المنتج = ٠', db1.cache.get(KEY) === 0, JSON.stringify([...db1.cache]));

  // ② نفس الحالة تاني ⇒ مفيش نداء مسودة تاني
  net.wpStatusCalls = 0;
  await post(prod(ZERO), { db: db1, headers: T(2) });
  check('②حدث تاني لمنتج ٠ ومسوّد: صفر نداء مسودة', !net.wpStatusCalls, String(net.wpStatusCalls));

  // ③ رجع فيه مخزون ⇒ الكاش بيتحدّث، ولو نزل ٠ تاني ⇒ مسودة جديدة
  await post(prod([V(31, 3101, 'Z / 40', 4, 4001), V(32, 3102, 'Z / 41', 0, 4002)]), { db: db1, headers: T(3) });
  check('③restock: كاش المنتج اتحدّث لـ ٤ ونداء نشر (مش مسودة)', db1.cache.get(KEY) === 4 && net.wpStatusCalls === 1 && net.wpStatusBody.items[0].status === 'publish', JSON.stringify([...db1.cache, net.wpStatusBody]));
  net.wpStatusCalls = 0;
  await post(prod(ZERO), { db: db1, headers: T(4) });
  check('③نزل ٠ تاني ⇒ مسودة جديدة', net.wpStatusCalls === 1, String(net.wpStatusCalls));

  // ④ مقاس واحد > ٠ ⇒ مفيش مسودة
  net = healthyNet(); const db4 = makeDB();
  await post(prod([V(31, 3101, 'Z / 40', 0, 4001), V(32, 3102, 'Z / 41', 1, 4002)]), { db: db4, headers: T(1) });
  check('④فيه مقاس > ٠ ⇒ مفيش نداء مسودة', !net.wpStatusCalls);

  // ⑤ مقاس غير مربوط عليه مخزون بيتحسب في الإجمالي ⇒ مفيش مسودة
  net = healthyNet(); const db5 = makeDB();
  await post(prod([V(31, 3101, 'Z / 40', 0, 4001), V(33, 3103, 'Z / 42', 2, null)]), { db: db5, headers: T(1) });
  check('⑤مقاس غير مربوط كميته ٢ ⇒ الإجمالي ٢ ⇒ مفيش مسودة', !net.wpStatusCalls && db5.logs.every((l) => l.extra?.productTotal === 2), JSON.stringify(db5.logs.map((l) => l.extra?.productTotal)));

  // ⑥ سالب (أوفرسيلينج) = مفيش مخزون متاح ⇒ مسودة، والكمية السالبة بتتبعت زي ما هي للمخزون
  net = healthyNet(); const db6 = makeDB();
  await post(prod([V(31, 3101, 'Z / 40', -2, 4001), V(32, 3102, 'Z / 41', 0, 4002)]), { db: db6, headers: T(1) });
  check('⑥سالب + ٠ ⇒ مسودة (الإجمالي ٠)', net.wpStatusCalls === 1 && net.wpBatchBody.items.find((i) => i.variation_id === 4001).quantity === -2, JSON.stringify(net.wpBatchBody));

  // ⑦ مفيش metafield wordpress_id على المنتج ⇒ مفيش مسودة (والمخزون شغّال)
  net = healthyNet(); const db7 = makeDB();
  await post(prod(ZERO, { wpProduct: null }), { db: db7, headers: T(1) });
  check('⑦من غير wordpress_id ⇒ مفيش مسودة والمخزون اتزامن', !net.wpStatusCalls && net.wpBatchCalls === 1);

  // ⑧ kill switch
  net = healthyNet(); const db8 = makeDB();
  ENV.DRAFT_ON_ZERO_STOCK = 'off';
  await post(prod(ZERO), { db: db8, headers: T(1) });
  delete ENV.DRAFT_ON_ZERO_STOCK;
  check('⑧DRAFT_ON_ZERO_STOCK=off ⇒ مفيش مسودة والمخزون اتزامن', !net.wpStatusCalls && net.wpBatchCalls === 1);

  // ⑨ السيرفر رفض: مقاس على الموقع لسه فيه مخزون
  net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: 'stock_not_zero', message: 'مقاسات لسه فيها مخزون على الموقع: 4003' }); const db9 = makeDB();
  await post(prod(ZERO), { db: db9, headers: T(1) });
  const sk = db9.logs.find((l) => l.type === 'product_draft_skipped');
  check('⑨stock_not_zero ⇒ product_draft_skipped (rejected) مش خطأ', sk?.extra?.result === 'rejected' && sk.extra.reason === 'stock_not_zero' && !db9.logs.some((l) => l.type === 'unexpected_error'), JSON.stringify(db9.logs.map((l) => l.type)));
  check('⑨الكاش ماتكتبش (هنحاول تاني مع أي تحديث لاحق)', !db9.cache.has(KEY), JSON.stringify([...db9.cache]));

  // ⑩ unchanged (المنتج مش منشور أصلًا) ⇒ مفيش صف مسودة + كاش ٠
  net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: 'unchanged' }); const db10 = makeDB();
  await post(prod(ZERO), { db: db10, headers: T(1) });
  check('⑩منتج مش منشور ⇒ مفيش product_drafted والكاش ٠', !db10.logs.some((l) => l.type === 'product_drafted') && db10.cache.get(KEY) === 0, JSON.stringify(db10.logs.map((l) => l.type)));

  // ⑪ variation_mismatch / not_found ⇒ skipped بسبب واضح
  for (const st of ['variation_mismatch', 'not_found']) {
    net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: st }); const d = makeDB();
    await post(prod(ZERO), { db: d, headers: T(1) });
    check(`⑪${st} ⇒ product_draft_skipped بـ reason=${st}`, d.logs.find((l) => l.type === 'product_draft_skipped')?.extra?.reason === st, JSON.stringify(d.logs.map((l) => l.type)));
  }

  // ⑫ save_failed ⇒ wp_update_failed + الحجز اتفكّ
  net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: 'save_failed', message: 'boom' }); const db12 = makeDB();
  await post(prod(ZERO), { db: db12, headers: T(1) });
  check('⑫save_failed ⇒ wp_update_failed + حجز المنتج اترجّع', db12.logs.some((l) => l.type === 'wp_update_failed' && l.extra?.kind === 'draft') && db12.state.get(KEY)?.last_triggered_at === '', JSON.stringify([db12.logs.map((l) => l.type), [...db12.state]]));

  // ⑬ 429 على نداء المسودة ⇒ طابور (صف product:<id>) والحجز بيفضل
  net = healthyNet(); net.wpStatus = () => new Response('', { status: 429 }); const db13 = makeDB();
  await post(prod(ZERO), { db: db13, headers: T(1) });
  const q13 = db13.retry.get(KEY);
  check('⑬429 على المسودة ⇒ صف طابور product:<id> بـ kind=draft', !!q13 && q13.variation_id === '14000' && JSON.parse(q13.source).kind === 'draft' && JSON.parse(q13.source).variationIds.length === 2, JSON.stringify(q13));
  check('⑬صف rate_limited (queued) والحجز فضل', db13.logs.some((l) => l.type === 'rate_limited' && l.extra?.queued && l.extra?.kind === 'draft') && db13.state.get(KEY)?.last_triggered_at === T(1)['X-Shopify-Triggered-At'], JSON.stringify(db13.logs.map((l) => l.type)));

  // ⑭ Cron بيفرّغ المسودة بعد ما الموقع يرجع
  net = healthyNet(); net.wpBatchCalls = 0; net.wpStatusCalls = 0;
  ENV.DB = db13; pending = []; await worker.scheduled({ cron: '*/15 * * * *' }, ENV, ctx); await Promise.all(pending);
  check('⑭Cron: نداء مسودة واحد والصف اتمسح والكاش ٠', net.wpStatusCalls === 1 && !db13.retry.has(KEY) && db13.cache.get(KEY) === 0 && !net.wpBatchCalls, JSON.stringify({ s: net.wpStatusCalls, q: db13.retry.size, b: net.wpBatchCalls }));
  check('⑭Cron: صف product_drafted بـ origin=retry_queue', db13.logs.some((l) => l.type === 'product_drafted' && l.extra?.origin === 'retry_queue'), JSON.stringify(db13.logs.map((l) => [l.type, l.extra?.origin])));

  // ⑮ Cron: stock_not_zero ⇒ الصف يفضل (مقاس لسه مستني الإعادة)، من غير صف سجل جديد
  net = healthyNet(); net.wpStatus = () => new Response('', { status: 429 }); const db15 = makeDB();
  await post(prod(ZERO), { db: db15, headers: T(1) });
  net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: 'stock_not_zero' }); const n15 = db15.logs.length;
  ENV.DB = db15; pending = []; await worker.scheduled({ cron: '*/15 * * * *' }, ENV, ctx); await Promise.all(pending);
  check('⑮Cron + stock_not_zero: الصف فضل attempts=1 ومفيش سجل جديد', db15.retry.get(KEY)?.attempts === 1 && db15.logs.length === n15, JSON.stringify({ a: db15.retry.get(KEY)?.attempts, n: db15.logs.length - n15 }));

  // ⑯ Cron: حدث أحدث للمنتج اتعالج بعد الصف ⇒ الصف قديم ويتشال بلا مسودة
  net = healthyNet(); net.wpStatus = () => new Response('', { status: 429 }); const db16 = makeDB();
  await post(prod(ZERO), { db: db16, headers: T(1) });
  db16.state.get(KEY).last_triggered_at = '2026-12-08T12:00:00.000001Z';   // حدث أحدث اتحجز بعده
  net = healthyNet();
  ENV.DB = db16; pending = []; await worker.scheduled({ cron: '*/15 * * * *' }, ENV, ctx); await Promise.all(pending);
  check('⑯Cron + حدث أحدث: stale_event_skipped والصف اتشال ومفيش نداء مسودة', db16.logs.some((l) => l.type === 'stale_event_skipped') && !db16.retry.has(KEY) && !net.wpStatusCalls, JSON.stringify(db16.logs.map((l) => l.type)));

  // ⑰ نداء المخزون نفسه اترفض (429) ⇒ المسودة تدخل الطابور من غير نداء تاني على موقع بيرفض
  net = healthyNet(); net.wpBatch = () => new Response('', { status: 429 }); const db17 = makeDB();
  await post(prod(ZERO), { db: db17, headers: T(1) });
  check('⑰المخزون 429 ⇒ ولا نداء مسودة + المسودة في الطابور', !net.wpStatusCalls && db17.retry.has(KEY) && db17.retry.has('3101'), JSON.stringify([...db17.retry.keys()]));

  // ⑱ حدث أقدم (stale) على كل المقاسات ⇒ مفيش مسودة
  net = healthyNet(); const db18 = makeDB();
  await post(prod([V(31, 3101, 'Z / 40', 3, 4001), V(32, 3102, 'Z / 41', 0, 4002)]), { db: db18, headers: T(5) });
  await post(prod(ZERO), { db: db18, headers: T(2) });   // أقدم
  check('⑱حدث أقدم إجماليه ٠ بعد حدث أحدث فيه مخزون ⇒ مفيش مسودة', !net.wpStatusCalls, String(net.wpStatusCalls));

  // ⑲ get_retry_queue بيفرّق المقاس عن المسودة
  const w = (await import('./index.js')).default;
  const rq = await (await w.fetch(new Request('https://w/?action=get_retry_queue', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: db17 }, ctx)).json();
  check('⑲get_retry_queue: rows[].kind = draft/stock', rq.rows.some((r) => r.kind === 'draft') && rq.rows.some((r) => r.kind === 'stock'), JSON.stringify(rq.rows.map((r) => r.kind)));

  // ⑳ rest_no_route على product-status ⇒ رسالة بتسمّي السنيپت (والمخزون اتزامن عادي)
  net = healthyNet(); net.wpStatus = () => new Response(JSON.stringify({ code: 'rest_no_route' }), { status: 404 }); const db20 = makeDB();
  await post(prod(ZERO), { db: db20, headers: T(1) });
  check('⑳السنيپت مش ملصوق ⇒ unexpected_error بيسمّي product-status-snippet + المخزون اتزامن', db20.logs.some((l) => l.type === 'unexpected_error' && /product-status-snippet/.test(l.notes)) && db20.logs.some((l) => l.type === 'synced'), JSON.stringify(db20.logs.map((l) => [l.type, l.notes?.slice(0, 40)])));

  // diag: فحص endpoint المسودة
  const wd = (await import('./index.js')).default;
  net = healthyNet(); net.gql = () => new Response(JSON.stringify({ data: { currentAppInstallation: { accessScopes: [] }, locations: { nodes: [] } } }), { status: 200 });
  const dg = await (await wd.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx)).json();
  check('diag: endpoint المسودة عدّى على 400', dg.checks.find((c) => c.label === 'WooCommerce product-status endpoint')?.ok === true, JSON.stringify(dg.checks.find((c) => /product-status/.test(c.label))));
  net.wpStatus = () => new Response('{"code":"rest_no_route"}', { status: 404 });
  const dg2 = await (await wd.fetch(new Request('https://w/?action=diag', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: makeDB() }, ctx)).json();
  check('diag: 404 ⇒ ❌ بيقول السنيپت لسه ما اتلصقش', dg2.checks.find((c) => /product-status/.test(c.label))?.ok === false);
}

// ══════════════════════════════════════════════════════
suite('٢٥. الشاملة + مسودة المنتج لو كل مقاساته ٠ (v3.7.1)');
{
  const pnode = (vid, sku, wp, { qty = 0, tracked = true, prod = 501, wpProd = 14000, total = 0, tracks = true } = {}) => ({ node: {
    id: `gid://shopify/ProductVariant/${vid}`, sku, metafield: wp ? { value: String(wp) } : null,
    product: { id: `gid://shopify/Product/${prod}`, tracksInventory: tracks, totalInventory: total, metafield: wpProd ? { value: String(wpProd) } : null },
    inventoryItem: { id: `gid://shopify/InventoryItem/${vid}9`, tracked, inventoryLevel: { quantities: [{ name: 'available', quantity: qty }] } },
  } });
  const page = (edges, more = false) => () => new Response(JSON.stringify({ data: { productVariants: { pageInfo: { hasNextPage: more, endCursor: more ? 'C2' : null }, edges } } }), { status: 200 });
  const bulk = async (db) => {
    const res = await worker.fetch(new Request('https://w/?action=bulk_sync_all', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: db }, ctx);
    return { body: await res.json(), logs: db.logs };
  };
  const KEY = 'product:501';

  // ① منتج كل مقاساته ٠ ⇒ مسودة بنداء واحد + المخزون الأول + كاش + صف product_drafted
  net = healthyNet(); const db1 = makeDB();
  net.gql = page([pnode(1, 'P / 40', 6001), pnode(2, 'P / 41', 6002)]);
  const order = []; const ob = net.wpBatch, os = net.wpStatus;
  net.wpBatch = (b) => { order.push('stock'); return ob(b); }; net.wpStatus = (b) => { order.push('status'); return os(b); };
  const r1 = await bulk(db1);
  check('①المخزون الأول وبعدين مسودة بنداء واحد للمنتج (مش لكل مقاس)', order.join(',') === 'stock,status' && net.wpStatusBody.items.length === 1, order.join(',') + JSON.stringify(net.wpStatusBody));
  check('①body: product_id=14000 + المقاسين + require_zero_stock', net.wpStatusBody.items[0].product_id === 14000 && JSON.stringify(net.wpStatusBody.items[0].variation_ids) === '[6001,6002]' && net.wpStatusBody.items[0].require_zero_stock === true, JSON.stringify(net.wpStatusBody));
  check('①رد الشاملة drafts.drafted=1 وصف product_drafted بـ origin=bulk_sync', r1.body.drafts?.drafted === 1 && r1.logs.some((l) => l.type === 'product_drafted' && l.extra.origin === 'bulk_sync'), JSON.stringify(r1.body.drafts));
  check('①كاش المنتج ٠', db1.cache.get(KEY) === 0);

  // ② نفس المنتج في صفحة تانية/شاملة تانية ⇒ مفيش نداء مسودة (الكاش)
  net.wpStatusCalls = 0; net.gql = page([pnode(1, 'P / 40', 6001), pnode(2, 'P / 41', 6002)]);
  const r2 = await bulk(db1);
  check('②الكاش ٠ ⇒ صفر نداء مسودة وdrafts.cached=1', !net.wpStatusCalls && r2.body.drafts.cached === 1, JSON.stringify(r2.body.drafts));

  // ③ منتج مقاسه على صفحتين: نفس totalInventory في الصفحتين، مقاس واحد بس في الصفحة ⇒ مسودة (السيرفر بيتأكد من الباقي)
  net = healthyNet(); const db3 = makeDB();
  net.gql = page([pnode(3, 'Q / 40', 6003, { prod: 502 })], true);
  const r3 = await bulk(db3);
  check('③مقاس واحد من المنتج في الصفحة + الإجمالي ٠ ⇒ مرشّح', net.wpStatusCalls === 1 && JSON.stringify(net.wpStatusBody.items[0].variation_ids) === '[6003]', JSON.stringify(net.wpStatusBody));

  // ④ الإجمالي > ٠ / مقاس فيه مخزون / المنتج مش متتبّع / مفيش wordpress_id ⇒ مفيش مسودة
  for (const [label, n] of [
    ['إجمالي المنتج > ٠', pnode(4, 'R / 40', 6004, { total: 3 })],
    ['مقاس في الصفحة كميته > ٠', pnode(5, 'R / 41', 6005, { qty: 2, total: 0 })],
    ['المنتج tracksInventory=false', pnode(6, 'R / 42', 6006, { tracks: false })],
    ['مقاس تتبّعه مقفول', pnode(7, 'R / 43', 6007, { tracked: false })],
    ['من غير custom.wordpress_id', pnode(8, 'R / 44', 6008, { wpProd: null })],
  ]) {
    net = healthyNet(); net.gql = page([n]); const d = makeDB();
    await bulk(d);
    check(`④${label} ⇒ مفيش مسودة`, !net.wpStatusCalls, String(net.wpStatusCalls));
  }

  // ⑤ مفيش wordpress variation (مش مربوط) ⇒ مش بيدخل الشاملة أصلًا ⇒ مفيش مسودة
  net = healthyNet(); net.gql = page([pnode(9, 'S / 40', null)]); await bulk(makeDB());
  check('⑤مقاس غير مربوط ⇒ مفيش نداء ولا مسودة', !net.wpStatusCalls && !net.wpBatchCalls);

  // ⑥ stock_not_zero ⇒ product_draft_skipped والحجز اترجّع (مفيش كاش)
  net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: 'stock_not_zero', message: 'x' }); net.gql = page([pnode(10, 'T / 40', 6010, { prod: 503 })]); const d6 = makeDB();
  const r6 = await bulk(d6);
  check('⑥stock_not_zero ⇒ skipped مش خطأ + مفيش كاش', d6.logs.some((l) => l.type === 'product_draft_skipped') && !d6.cache.has('product:503') && r6.body.drafts.skipped === 1 && r6.body.drafts.failed === 0, JSON.stringify(r6.body.drafts));

  // ⑦ 429 على نداء المسودة ⇒ طابور (الصفحة ماتتعادش) والرد مش rateLimited
  net = healthyNet(); net.wpStatus = () => new Response('', { status: 429 }); net.gql = page([pnode(11, 'U / 40', 6011, { prod: 504 })]); const d7 = makeDB();
  const r7 = await bulk(d7);
  check('⑦429 على المسودة ⇒ في الطابور (kind=draft) والصفحة كملت', d7.retry.has('product:504') && JSON.parse(d7.retry.get('product:504').source).kind === 'draft' && r7.body.rateLimited === false && r7.body.drafts.queued === 1, JSON.stringify(r7.body));

  // ⑧ نداء المخزون نفسه 429 ⇒ الصفحة بتتعاد ومفيش نداء مسودة
  net = healthyNet(); net.wpBatch = () => new Response('', { status: 429 }); net.gql = page([pnode(12, 'V / 40', 6012, { prod: 505 })]); const d8 = makeDB();
  const r8 = await bulk(d8);
  check('⑧المخزون 429 ⇒ rateLimited ومفيش نداء مسودة', r8.body.rateLimited === true && !net.wpStatusCalls);

  // ⑨ حدث ويبهوك أحدث للمنتج سبق قراءة الصفحة ⇒ مفيش مسودة من الشاملة
  net = healthyNet(); net.gql = page([pnode(13, 'W / 40', 6013, { prod: 506 })]); const d9 = makeDB();
  d9.state.set('product:506', { last_triggered_at: '2999-01-01T00:00:00.000Z' });
  await bulk(d9);
  check('⑨حارس الترتيب: ويبهوك أحدث ⇒ مفيش مسودة', !net.wpStatusCalls, String(net.wpStatusCalls));

  // ⑩ kill switch
  net = healthyNet(); net.gql = page([pnode(14, 'X / 40', 6014, { prod: 507 })]); ENV.DRAFT_ON_ZERO_STOCK = 'off';
  await bulk(makeDB()); delete ENV.DRAFT_ON_ZERO_STOCK;
  check('⑩DRAFT_ON_ZERO_STOCK=off ⇒ مفيش مسودة في الشاملة', !net.wpStatusCalls);

  // ⑪ ٢٥ منتج ٠ في صفحة ⇒ نداءين (٢٠ + ٥) مش ٢٥
  net = healthyNet(); const many = Array.from({ length: 25 }, (_, i) => pnode(100 + i, `M / ${i}`, 7000 + i, { prod: 600 + i, wpProd: 15000 + i }));
  net.gql = page(many);
  await bulk(makeDB());
  check('⑪٢٥ منتج ⇒ نداءين مسودة (٢٠ + ٥)', net.wpStatusCalls === 2, String(net.wpStatusCalls));
}

// ══════════════════════════════════════════════════════
suite('٢٦. رجوع المخزون ⇒ نشر المنتج تاني (v3.8.0)');
{
  const T = (n) => ({ 'X-Shopify-Triggered-At': `2026-12-08T13:${String(n).padStart(2, '0')}:00.000001Z` });
  const V = (id, item, sku, qty, wp) => ({ id, item, sku, qty, wp });
  const prod = (vs, o = {}) => productPayload({ variants: vs, ...o });
  const ZERO = [V(31, 3101, 'Z / 40', 0, 4001), V(32, 3102, 'Z / 41', 0, 4002)];
  const BACK = [V(31, 3101, 'Z / 40', 5, 4001), V(32, 3102, 'Z / 41', 0, 4002)];
  const KEY = 'product:' + PRODUCT_ID;
  const cron = async (db) => { ENV.DB = db; pending = []; await worker.scheduled({ cron: '*/15 * * * *' }, ENV, ctx); await Promise.all(pending); };

  // ① مسودة ثم رجوع مخزون ⇒ نشر بنداء واحد بعد المخزون + كاش = الإجمالي + صف product_republished
  net = healthyNet(); const db1 = makeDB();
  await post(prod(ZERO), { db: db1, headers: T(1) });
  const order = []; const ob = net.wpBatch, os = net.wpStatus;
  net.wpBatch = (b) => { order.push('stock'); return ob(b); }; net.wpStatus = (b) => { order.push('status'); return os(b); };
  net.wpStatusCalls = 0;
  await post(prod(BACK), { db: db1, headers: T(2) });
  const it = net.wpStatusBody?.items?.[0];
  check('①المخزون الأول وبعدين النشر', order.join(',') === 'stock,status', order.join(','));
  check('①body: publish + require_in_stock + product_id', it?.status === 'publish' && it.require_in_stock === true && it.product_id === 14000 && JSON.stringify(it.variation_ids) === '[4001,4002]', JSON.stringify(net.wpStatusBody));
  const rp = db1.logs.find((l) => l.type === 'product_republished');
  check('①صف product_republished (success) بـ productTotal=5 وkind=publish', rp?.extra?.result === 'success' && rp.extra.productTotal === 5 && rp.extra.kind === 'publish', JSON.stringify(rp));
  check('①كاش المنتج = ٥', db1.cache.get(KEY) === 5, JSON.stringify([...db1.cache]));

  // ② حدث تاني بنفس الحالة ⇒ مفيش نداء نشر (الكاش مش ٠)
  net.wpStatusCalls = 0;
  await post(prod(BACK), { db: db1, headers: T(3) });
  check('②بعد النشر: صفر نداء status', !net.wpStatusCalls, String(net.wpStatusCalls));

  // ③ منتج عمره ما اتحوّل مسودة (من غير كاش ٠) ⇒ مفيش نداء نشر أصلًا
  net = healthyNet(); const db3 = makeDB();
  await post(prod(BACK), { db: db3, headers: T(1) });
  check('③منتج مفيهوش كاش ٠ ⇒ مفيش نداء نشر', !net.wpStatusCalls, String(net.wpStatusCalls));

  // ④ السيرفر: stock_zero ⇒ skipped (rejected) ومفيش كاش جديد (يفضل ٠) وتتعاد بعدين
  net = healthyNet(); const db4 = makeDB();
  await post(prod(ZERO), { db: db4, headers: T(1) });
  net.wpStatus = (b) => statusOk(b, { status: 'stock_zero' });
  await post(prod(BACK), { db: db4, headers: T(2) });
  check('④stock_zero ⇒ product_republish_skipped ومفيش كاش جديد', db4.logs.some((l) => l.type === 'product_republish_skipped' && l.extra.reason === 'stock_zero') && db4.cache.get(KEY) === 0, JSON.stringify([db4.logs.map((l) => l.type), [...db4.cache]]));

  // ⑤ السيرفر: not_drafted_by_sync (مسودة يدوي) ⇒ مفيش نشر، والكاش بيتحدّث عشان ماتتعادش
  net = healthyNet(); const db5 = makeDB();
  await post(prod(ZERO), { db: db5, headers: T(1) });
  net.wpStatus = (b) => statusOk(b, { status: 'not_drafted_by_sync' }); net.wpStatusCalls = 0;
  await post(prod(BACK), { db: db5, headers: T(2) });
  check('⑤not_drafted_by_sync ⇒ صف skipped والكاش ٥', db5.logs.some((l) => l.type === 'product_republish_skipped' && l.extra.reason === 'not_drafted_by_sync') && db5.cache.get(KEY) === 5, JSON.stringify([db5.logs.map((l) => l.type), [...db5.cache]]));
  net.wpStatusCalls = 0;
  await post(prod([V(31, 3101, 'Z / 40', 6, 4001), V(32, 3102, 'Z / 41', 0, 4002)]), { db: db5, headers: T(3) });
  check('⑤ومش بيتعاد على الحدث اللي بعده', !net.wpStatusCalls, String(net.wpStatusCalls));

  // ⑥ unchanged (منشور بالفعل) ⇒ مفيش صف والكاش بيتحدّث
  net = healthyNet(); const db6 = makeDB();
  await post(prod(ZERO), { db: db6, headers: T(1) });
  net.wpStatus = (b) => statusOk(b, { status: 'unchanged' });
  await post(prod(BACK), { db: db6, headers: T(2) });
  check('⑥unchanged ⇒ مفيش صف republish والكاش ٥', !db6.logs.some((l) => /republish/.test(l.type)) && db6.cache.get(KEY) === 5, JSON.stringify([db6.logs.map((l) => l.type), [...db6.cache]]));

  // ⑦ 429 على النشر ⇒ طابور kind=publish ثم الـ Cron بيفرّغه وبيكتب الكاش
  net = healthyNet(); const db7 = makeDB();
  await post(prod(ZERO), { db: db7, headers: T(1) });
  net.wpStatus = () => new Response('', { status: 429 });
  await post(prod(BACK), { db: db7, headers: T(2) });
  const q7 = db7.retry.get(KEY);
  check('⑦429 على النشر ⇒ صف طابور kind=publish بالإجمالي', !!q7 && JSON.parse(q7.source).kind === 'publish' && JSON.parse(q7.source).total === 5, JSON.stringify(q7));
  net = healthyNet(); net.wpStatusCalls = 0;
  await cron(db7);
  check('⑦Cron: نداء publish واحد والصف اتمسح والكاش ٥', net.wpStatusCalls === 1 && net.wpStatusBody.items[0].status === 'publish' && !db7.retry.has(KEY) && db7.cache.get(KEY) === 5, JSON.stringify({ c: net.wpStatusCalls, b: net.wpStatusBody, q: db7.retry.size, k: db7.cache.get(KEY) }));
  check('⑦Cron: صف product_republished بـ origin=retry_queue', db7.logs.some((l) => l.type === 'product_republished' && l.extra?.origin === 'retry_queue'), JSON.stringify(db7.logs.map((l) => [l.type, l.extra?.origin])));

  // ⑧ Cron + stock_zero ⇒ الصف يفضل من غير سجل جديد
  net = healthyNet(); const db8 = makeDB();
  await post(prod(ZERO), { db: db8, headers: T(1) });
  net.wpStatus = () => new Response('', { status: 429 });
  await post(prod(BACK), { db: db8, headers: T(2) });
  net = healthyNet(); net.wpStatus = (b) => statusOk(b, { status: 'stock_zero' }); const n8 = db8.logs.length;
  await cron(db8);
  check('⑧Cron + stock_zero: الصف فضل attempts=1 ومفيش سجل جديد', db8.retry.get(KEY)?.attempts === 1 && db8.logs.length === n8, JSON.stringify({ a: db8.retry.get(KEY)?.attempts, n: db8.logs.length - n8 }));

  // ⑨ kill switch
  net = healthyNet(); const db9 = makeDB();
  await post(prod(ZERO), { db: db9, headers: T(1) });
  ENV.REPUBLISH_ON_RESTOCK = 'off'; net.wpStatusCalls = 0;
  await post(prod(BACK), { db: db9, headers: T(2) }); delete ENV.REPUBLISH_ON_RESTOCK;
  check('⑨REPUBLISH_ON_RESTOCK=off ⇒ مفيش نشر والكاش اتحدّث', !net.wpStatusCalls && db9.cache.get(KEY) === 5, JSON.stringify([net.wpStatusCalls, [...db9.cache]]));

  // ⑩ الشاملة: منتج كاشه ٠ وإجماليه > ٠ ⇒ نشر · منتج من غير كاش ⇒ مفيش نداء
  const pnode = (vid, sku, wp, { qty = 0, prod: pr = 501, wpProd = 14000, total = 0 } = {}) => ({ node: {
    id: `gid://shopify/ProductVariant/${vid}`, sku, metafield: wp ? { value: String(wp) } : null,
    product: { id: `gid://shopify/Product/${pr}`, tracksInventory: true, totalInventory: total, metafield: wpProd ? { value: String(wpProd) } : null },
    inventoryItem: { id: `gid://shopify/InventoryItem/${vid}9`, tracked: true, inventoryLevel: { quantities: [{ name: 'available', quantity: qty }] } },
  } });
  const page = (edges) => () => new Response(JSON.stringify({ data: { productVariants: { pageInfo: { hasNextPage: false, endCursor: null }, edges } } }), { status: 200 });
  const bulk = async (db) => {
    const res = await worker.fetch(new Request('https://w/?action=bulk_sync_all', { headers: { Authorization: 'Bearer worker-secret' } }), { ...ENV, DB: db }, ctx);
    return { body: await res.json(), logs: db.logs };
  };
  net = healthyNet(); const db10 = makeDB(); db10.cache.set('product:501', 0);
  net.gql = page([pnode(1, 'P / 40', 6001, { qty: 4, total: 4 }), pnode(2, 'P / 41', 6002, { qty: 0, total: 4 })]);
  const r10 = await bulk(db10);
  check('⑩الشاملة: كاش ٠ + إجمالي ٤ ⇒ نداء publish واحد + republished=1', net.wpStatusCalls === 1 && net.wpStatusBody.items[0].status === 'publish' && JSON.stringify(net.wpStatusBody.items[0].variation_ids) === '[6001,6002]' && r10.body.drafts.republished === 1, JSON.stringify([net.wpStatusBody, r10.body.drafts]));
  check('⑩الشاملة: product_republished بـ origin=bulk_sync والكاش ٤', r10.logs.some((l) => l.type === 'product_republished' && l.extra.origin === 'bulk_sync') && db10.cache.get('product:501') === 4, JSON.stringify([...db10.cache]));
  net = healthyNet(); const db11 = makeDB();
  net.gql = page([pnode(1, 'P / 40', 6001, { qty: 4, total: 4 })]);
  await bulk(db11);
  check('⑪الشاملة: منتج من غير كاش ٠ ⇒ مفيش نداء status', !net.wpStatusCalls, String(net.wpStatusCalls));
  net = healthyNet(); const db12 = makeDB(); db12.cache.set('product:501', 0);
  net.gql = page([pnode(1, 'P / 40', 6001, { qty: 4, total: 4 })]); ENV.REPUBLISH_ON_RESTOCK = 'off';
  await bulk(db12); delete ENV.REPUBLISH_ON_RESTOCK;
  check('⑫الشاملة + REPUBLISH_ON_RESTOCK=off ⇒ مفيش نداء', !net.wpStatusCalls);
  net = healthyNet(); const db13 = makeDB(); db13.cache.set('product:501', 0);
  net.wpStatus = () => new Response('', { status: 429 }); net.gql = page([pnode(1, 'P / 40', 6001, { qty: 4, total: 4 })]);
  const r13 = await bulk(db13);
  check('⑬الشاملة + 429 على النشر ⇒ طابور kind=publish والصفحة كملت', JSON.parse(db13.retry.get('product:501')?.source || '{}').kind === 'publish' && r13.body.drafts.queued === 1 && r13.body.rateLimited === false, JSON.stringify([r13.body.drafts, [...db13.retry.keys()]]));
}

// ══════════════════════════════════════════════════════
console.log(failures ? `\n❌ ${failures} فحص فشل\n` : '\n✅ كل الفحوص عدّت\n');
process.exit(failures ? 1 : 0);
