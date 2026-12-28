// EcomModa — Stylebox Stock Sync (Worker)
// skills: worker-builder v4.6.1 · html-builder v9.1.1 · constants v6.0.1 · woocommerce-sync-helper v2.2.0 · shopify-graphql-helper v3.2.0 · shopify-webhook-helper v1.0.0 — 28-12-2026 (worker-builder بس اتراجع)
// v3.9.0 (28-12-2026) — worker-builder v4.6.1: diag + سطري `تطبيق شوبيفاي (Custom App)` و`شوبيفاي API version` (من نفس API_VERSION)
//   · get_logs: limit/offset بيتقصّوا [1..100] و≥0 (كان limit سالب بيعدّي لـ SQL). مسار /webhook (HMAC) والـ cron ما اتلمسوش.
// ══════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════
// §CONSTANTS
// ══════════════════════════════════════════════════════
const TOOL_NAME = 'wp_stock_sync';
const TOOL_VERSION = '3.9.0';
const LOG_EXPORT_MAX = 2000;   // سقف التصدير — بيرجع للواجهة كـ `cap` عشان
                               // تعرف إن الملف اتقص بدل ما تقول «تم ✓» على ناقص
const API_VERSION = '2026-10';   // اتفحص على Shopify MCP 18-11-2026 — inventoryItem.variants سليم

// الاشتراك اتنقل من ويبهوك داشبورد شوبيفاي (Settings → Notifications) إلى
// Webhook Control Center (webhookSubscriptionCreate عبر الـ API) — 10-09-2026.
// الاشتراك المعمول بالـ API بيتوقّع بسر التطبيق نفسه (CLIENT_SECRET).
// ✅ v3.5.0 (07-12-2026): السر القديم SHOPIFY_WEBHOOK_SECRET اتشال من الكود بعد ما D1 أثبت إن
//    كل التسليمات (٥٬٧٣٧ في آخر ٣٠ يوم) signedWith=CLIENT_SECRET وصفر بالقديم.
//    🔴 غياب/تغيّر CLIENT_SECRET = كل تسليمة 401 والاستوك واقف.
const WEBHOOK_SECRET_VARS = ['CLIENT_SECRET'];

// ─── §CONSTANTS::bulk — المزامنة الشاملة (v3.2.0) ───
// سلسلة السقوف التلاتة — التلاتة مع بعض، ولا واحد يتغيّر لوحده
// (worker-builder Step 5A ⑪ — ممنوع يتقال رقم منهم لوحده)
// ① الواجهة       مفيش CHUNK: الواجهة بتنده **صفحة واحدة** في كل نداء والـ cursor
//                 بيمسك المكان، فالـ pagination نفسه هو التقسيم.
// ② الـ Worker    BULK_SYNC_PAGE_SIZE = 50 ← حارس **وقت**: ٥٠ variant، والمربوط
//                 منهم (٩ في المتوسط — ~١٬٠٢٠ من ~٥٬٨١٤، قياس الواجهة 20-11-2026)
//                 بياخد نداء WooCommerce واحد أو أكتر (دفعات ٢٠)، لازم يخلّصوا جوّه
//                 مهلة الواجهة (API_TIMEOUT_MS = 90 ث).
// ③ شوبيفاي       التكلفة: productVariants(first:50) + metafield + inventoryItem +
//                 inventoryLevel(locationId) ≈ ٥ نقط للـ variant (تقدير مش مقيس).
//                 الميزانية الآمنة ٧٠٠ (constants §1). **القياس الفعلي** بيرجع في
//                 `queryCost` في رد bulk_sync_all وفي diag — ولو طلع أعلى بكتير
//                 من التقدير، اتحسب `floor(700 ÷ actualQueryCost للـ variant)` وعدّل.
const BULK_SYNC_PAGE_SIZE = 50;

// ─── سقف الـ 429 — ميزانية النداءات (woocommerce-sync-helper Step 3.5) ───
// نافذة متحركة ≈ ٣٠ نداء / ٣٠–٦٠ ث على stylebox.online، **مشتركة بين كل الـ Workers**
// (استوك · أسعار · أوردرات). endpoint الدفعات: نداء واحد لكل ≤٢٠ variant بدل
// نداءين (GET+POST) لكل variant — الـ triple-check بيحصل على سيرفر ووردبريس.
const WP_BATCH_SIZE   = 20;    // عدد الـ items في النداء الواحد (حد السيرفر الأقصى ٥٠)
const WP_BATCH_GAP_MS = 1500;  // فاصل بين دفعتين متتاليتين — متوازي ممنوع (الموقع بيرجّع 500)
const RATE_LIMIT_DEFAULT_RETRY_SEC = 120;  // لو Retry-After غايب: النافذة بتفضى بعد ~١٫٥–٢ دقيقة سكون

// ─── §CONSTANTS::retryQueue — طابور إعادة الويبهوك (v3.3.0) ───
// الويبهوك اللي اتّرفض بـ 429 (سقف الاستضافة) كان بيضيع: شوبيفاي مابتعيدش بعد الـ 200.
// دلوقتي بيتحفظ في جدول wp_stock_sync_retry، والـ Cron (كل ١٥ دقيقة — wrangler.toml [triggers])
// بيفرّغه بنداء دفعات واحد (≤ RETRY_QUEUE_BATCH). ممنوع setTimeout/retry جوّه waitUntil:
// كل نداء زيادة وقت الضغط بيزوّد الـ 429 على النافذة المشتركة.
const RETRY_QUEUE_BATCH  = WP_BATCH_SIZE;          // أقصى عدد بيتفرّغ في الدورة = نداء ووردبريس واحد
const RETRY_MAX_AGE_MS   = 24 * 60 * 60 * 1000;    // بعد ٢٤ ساعة الحدث بيتسجّل فشل نهائي ويتشال
const RETRY_MAX_ATTEMPTS = 96;                     // ≈ ٩٦ دورة × ١٥ دقيقة = ٢٤ ساعة (كان ٢٤ لما الـ Cron كان كل ساعة)

// ─── §CONSTANTS::wpUnavailable (v3.4.0 · حادث 525 يوم 01-12-2026) ───
// الموقع واقع/عنده مشكلة SSL مع Cloudflare لحظيًا (520–526 · 502–504 · فشل شبكة · timeout) = عطل **عابر**
// مش رفض نهائي: الحدث بيدخل نفس طابور الـ 429 بدل unexpected_error (وإلا بيضيع للأبد — شوبيفاي مابتعيدش).
// 400/401/403/404 وردّ JSON غير مطابق **مش** هنا — فشل حقيقي يفضل unexpected_error.
// مصدر الرقم: صفوف D1 565379 (525 write) · 556620 (525 lookup) · 531793 (520 lookup).
const WP_UNAVAILABLE_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526]);
const WP_FETCH_TIMEOUT_MS = 25000;   // أطول من الـ ٨–١٢ ث المعتادة، وأقصر من حد waitUntil

// ─── §CONSTANTS::productWebhook (v3.7.0 · 08-12-2026) ───
// الويبهوك بقى `products/update` (زي Price-Sync) بدل `inventory_levels/update`. الـ payload فيه المنتج كله
// بكل variants، والكمية `variants[].inventory_quantity` = **available مجموع كل المواقع** (مفيش location_id).
// المتجر عنده موقع واحد (Shop location = LOCATION_ID) — لو اتفتح موقع تاني 🩺 فحص النظام بيحذّر.
// مفاتيح حالة المنتج (مش variant) في wp_stock_sync_state بتبدأ بالبادئة دي: `product:<shopify product id>`.
const PRODUCT_KEY_PREFIX = 'product:';
const WP_PRODUCT_STATUS_ROUTE = 'product-status';
const WP_PRODUCT_STATUS_BATCH = 20;                 // حد السنيپت في النداء الواحد   // ecommoda/v1/product-status — wordpress/product-status-snippet.php

// ════════════════════════════════════════════════════════════
// §LOG-REG — الحارس الديناميكي لقيم اللوج (الطبقة ٥)
// ════════════════════════════════════════════════════════════
// قطعة الأداة دي بس من log-values.json اللي جنبها — بتتحدّث معاه في نفس
// الـ commit. مفتاحه الزوج (tool, type) مش type لوحده، عشان أي أداة تانية
// بتكتب تحت tool مختلف (مفيش حالة كده هنا — كل قيم الأداة دي تحت
// wp_stock_sync بس، حقل tool مالوش أي override في log-values.json).
const LOG_REGISTRY = {
  wp_stock_sync: new Set([
    'login', 'logout', 'empty_payload_bug', 'gtin_mismatch', 'hmac_failed',
    'location_skipped', 'no_triggered_at_header', 'not_linked_yet',
    'sku_mismatch', 'stale_event_skipped', 'synced', 'unexpected_error',
    'variant_not_found', 'wp_update_failed', 'wp_variation_not_found',
    'rate_limited', 'no_stock_change_skipped', 'quantity_unavailable', 'wp_unavailable_queued',
    'logs_deleted', 'product_drafted', 'product_draft_skipped',
    // v3.8.1: كانوا في log-values.json من v3.8.0 بس ناقصين هنا ⇒ 62 صف اتعلّموا _unregistered + تنبيه مفتوح في log_value_alerts
    'product_republished', 'product_republish_skipped',
  ]),
};

const isRegisteredLogValue = (tool, type) => !!LOG_REGISTRY[tool]?.has(type);

// UPSERT على (source_tool, tool, type) — صف واحد لكل قيمة، hits بيعدّ.
// الحدث الكامل مش بيضيع: الصف الأصلي موجود في logs وعليه _unregistered،
// والجدول ده فهرس مش سجل تاني — عشان كده dedupe مش صف لكل حدث.
const LOG_ALERT_SQL = `
  INSERT INTO log_value_alerts
    (source_tool, tool, type, first_seen, last_seen, hits,
     worker_version, sample_order_name, sample_employee, sample_notes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(source_tool, tool, type) DO UPDATE SET
    last_seen         = excluded.last_seen,
    hits              = log_value_alerts.hits + excluded.hits,
    worker_version    = excluded.worker_version,
    sample_order_name = excluded.sample_order_name,
    sample_employee   = excluded.sample_employee,
    sample_notes      = excluded.sample_notes,
    status            = CASE WHEN log_value_alerts.status = 'ignored'
                             THEN 'ignored' ELSE 'open' END
`;

// فشل التنبيه ممنوع يأثر على أي حاجة — try/catch صامت. بتجمّع التكرار
// جوّه نفس الدفعة في صف واحد (hits) قبل ما تكتب.
async function noteUnregisteredLogValues(db, entries) {
  const byPair = new Map();
  for (const e of entries) {
    const key = `${e.tool}\u0000${e.type}`;
    const acc = byPair.get(key);
    if (acc) { acc.hits++; continue; }
    byPair.set(key, { entry: e, hits: 1 });
  }
  const now = new Date().toISOString();
  for (const { entry, hits } of byPair.values()) {
    try {
      await db.prepare(LOG_ALERT_SQL).bind(
        TOOL_NAME, entry.tool ?? '(بدون tool)', entry.type ?? '(بدون type)',
        now, now, hits, TOOL_VERSION,
        entry.orderName ?? null, entry.employee ?? null,
        entry.notes ? String(entry.notes).slice(0, 200) : null,
      ).run();
    } catch (e) { /* متعمّد: التنبيه فهرس، وفشله أهون من تعطيل الأداة */ }
  }
}

// ══════════════════════════════════════════════════════
// §CORS — Option B (write tool, strict allowlist)
// ملاحظة: الـ CORS هنا بيحمي فقط الـ endpoints الإدارية (get_logs،
// check_employee، إلخ) لو اتفتحت من متصفح — مسار الويبهوك نفسه
// (POST /webhook) بييجي من سيرفر Shopify مش من متصفح،
// فمش بيعتمد على الـ CORS أساساً.
// ══════════════════════════════════════════════════════
const ALLOWED_ORIGINS = [
  'https://ecommoda-dev.github.io',
];
function getCORS(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}

// ══════════════════════════════════════════════════════
// §HELPERS
// ══════════════════════════════════════════════════════
function json(data, status = 200, request = null) {
  const headers = { 'Content-Type': 'application/json' };
  Object.assign(headers, request ? getCORS(request) : { 'Access-Control-Allow-Origin': '*' });
  return new Response(JSON.stringify(data), { status, headers });
}

// ── §HELPERS::safeWriteLog ──
// 🔴 فشل D1 مايتبلعش (Step 5A ⑦). بيرجّع false عشان المنادي يقدر يرجّعه للواجهة.
async function safeWriteLog(db, entry) {
  try { await writeLog(db, entry); return true; }
  catch (e) {
    console.error('[writeLog FAILED]', entry.tool, entry.type, entry.sku || '', e.message);
    return false;
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── §HELPERS::safeEqual ──
// مقارنة ثابتة الزمن — `===` على الـ digest بيسرّب معلومات توقيت.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ── §HELPERS::verifyShopifyHmac ──
// تحقق من توقيع Shopify على الـ raw body بسر واحد محدّد.
// ⚠️ `!secret` لازم ترجع false صراحةً: من غير الحارس ده، سر ناقص بيتحوّل
// لـ encode(undefined) — يعني الـ Worker بيحسب digest بسر اسمه حرفيًا
// "undefined" ويقارن بيه، فالفشل بيبقى شكله "توقيع غلط" مش "السر ناقص".
// و`.trim()` مقصودة: مسافة زايدة في قيمة السر في الداشبورد بتفشل بصمت.
async function verifyShopifyHmac(secret, rawBody, hmacHeader) {
  if (!secret || !hmacHeader) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(String(secret).trim()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  const digest = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
  return safeEqual(digest, hmacHeader);
}

// ── §HELPERS::verifyShopifyHmacAny ──
// بيجرّب أسرار §CONSTANTS وبيرجّع اسم السر اللي طابق (بيتسجّل في D1 مع كل تسليمة).
// دلوقتي ليستة من سر واحد (CLIENT_SECRET) — الدالة فضلت عشان لو احتجنا تدوير سر تاني.
async function verifyShopifyHmacAny(env, rawBody, hmacHeader) {
  for (const name of WEBHOOK_SECRET_VARS) {
    if (!env[name]) continue;
    if (await verifyShopifyHmac(env[name], rawBody, hmacHeader)) {
      return { valid: true, signedWith: name };
    }
  }
  return { valid: false, signedWith: null };
}

// ── §HELPERS::toQuantity ──
// بترجّع رقم صحيح أو null — **مش** صفر. الفرق ده هو كل الحكاية:
// `Number(null)` و`Number('')` الاتنين بيرجّعوا **0**، فأي محاولة "تنضيف"
// بـ Number() لوحدها كانت هتحوّل كمية غايبة لصفر وتصفّر استوك المنتج
// على ووردبريس وتسجّلها `synced`. القيم غير الرقمية بترجع null عشان
// المنادي يوقف صراحةً.
function toQuantity(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// ── §HELPERS::payload (v3.7.0) — قراءة payload ويبهوك المنتج ──
// الـ id الرقمي من `id` أو من آخر جزء في admin_graphql_api_id (includeFields في الاشتراك بتحتفظ بالتاني).
function payloadId(obj) {
  if (obj && obj.id !== undefined && obj.id !== null && /^\d+$/.test(String(obj.id))) return String(obj.id);
  const m = String(obj?.admin_graphql_api_id || '').match(/\/(\d+)$/);
  return m ? m[1] : null;
}

// metafield من مصفوفة payload (namespace/key/value). ⚠️ القيمة في REST payload بتيجي **رقم** (14018) مش نص
// زي GraphQL — فالمقارنة والتحويل لازم يقبلوا الاتنين. بيرجّع null لو غايبة أو فاضية.
function payloadMetafield(arr, namespace, key) {
  if (!Array.isArray(arr)) return null;
  const mf = arr.find((m) => m && m.namespace === namespace && m.key === key);
  if (!mf || mf.value === undefined || mf.value === null || String(mf.value).trim() === '') return null;
  return mf.value;
}

// رقم صحيح موجب أو null (رقم أو نص أرقام بس) — مفيش تحويل صامت لصفر/NaN.
function toPositiveInt(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// ── §HELPERS::normalizeTriggeredAt ──
// حارس الترتيب بيقارن الطوابع الزمنية **كنص** (شرط SQL)، فالصيغة لازم
// تبقى متسقة. لكن الحل الساذج — `new Date(raw).toISOString()` على طول —
// **بيكسر أكتر مما بيصلّح**:
//   ١. شوبيفاي بتبعت دقة ميكروثانية (`...:07.588456Z`) و toISOString
//      بترجّع ميلي بس (`...:07.588Z`) — يعني قص دقة على كل حدث.
//   ٢. الجدول فيه بالفعل آلاف القيم الخام المتخزّنة بالصيغة الأصلية،
//      فمقارنة قيمة مقصوصة بقيمة خام بتدي نتايج عشوائية عند نفس الثانية.
// فالقاعدة هنا: لو الصيغة أصلاً ISO-UTC (وهي كده دايمًا من شوبيفاي)،
// سيبها **زي ما هي بالحرف** — متسقة مع المتخزّن ومحتفظة بكامل الدقة.
// التحويل بيحصل بس لو وصلت صيغة غير متوقّعة، وغير القابل للقراءة بيرجع
// null فيتخطى الحارس بوعي (no_triggered_at_header) بدل مقارنة غلط.
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function normalizeTriggeredAt(raw) {
  if (!raw) return null;
  const v = String(raw).trim();
  if (ISO_UTC_RE.test(v)) return v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// ══════════════════════════════════════════════════════
// SHARED: Auth & Logging Functions — EcomModa D1 Pattern v1.3.0
// Copy this block VERBATIM into every Worker — no modifications
// ══════════════════════════════════════════════════════
async function verifyEmployee(db, username, pin) {
  const row = await db.prepare(
    'SELECT display_name, is_active FROM employees WHERE username = ? AND pin = ?'
  ).bind(username, pin).first();
  if (!row) return null;
  if (!row.is_active) throw new Error('الحساب موقوف — تواصل مع المسؤول');
  db.prepare('UPDATE employees SET last_login = ? WHERE username = ?')
    .bind(new Date().toISOString(), username).run().catch(() => {});
  return row.display_name;
}

async function checkEmployee(db, username) {
  const row = await db.prepare(
    'SELECT is_active, pin FROM employees WHERE username = ?'
  ).bind(username).first();
  if (!row) return { exists: false, hasPin: false, isActive: false };
  return { exists: true, hasPin: !!row.pin, isActive: !!row.is_active };
}

async function registerPin(db, username, pin) {
  const row = await db.prepare(
    'SELECT pin, is_active FROM employees WHERE username = ?'
  ).bind(username).first();
  if (!row) throw new Error('اسم المستخدم غير موجود');
  if (!row.is_active) throw new Error('الحساب موقوف — تواصل مع المسؤول');
  if (row.pin) throw new Error('هذا المستخدم مسجّل بالفعل — تواصل مع المسؤول لإعادة الضبط');
  await db.prepare('UPDATE employees SET pin = ? WHERE username = ?').bind(pin, username).run();
  return true;
}

// ⚠️ خروج عن «copy verbatim» بقصد — الحارس الديناميكي (§LOG-REG، Step 7-ج
// في ecommoda-worker-builder) لازم يتحط جوّه writeLog نفسها. مفيش رفض كتابة
// أبدًا: الصف بيتكتب عادي والتنبيه بيتبعت بعده، جوّه try/catch صامت.
async function writeLog(db, entry) {
  const unregistered = !isRegisteredLogValue(entry.tool, entry.type);
  const extra = unregistered
    ? { ...(entry.extra || {}), _unregistered: true }
    : entry.extra;

  await db.prepare(`
    INSERT INTO logs
      (timestamp, tool, type, employee, order_id, order_name,
       sku, product_title, delta, value_before, value_after, notes, extra)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    entry.timestamp ?? new Date().toISOString(),
    entry.tool,
    entry.type,
    entry.employee ?? null,
    entry.orderId ?? null,
    entry.orderName ?? null,
    entry.sku ?? null,
    entry.productTitle ?? null,
    entry.delta ?? null,
    entry.valueBefore ?? null,
    entry.valueAfter ?? null,
    entry.notes ?? null,
    extra ? JSON.stringify(extra) : null
  ).run();

  if (unregistered) await noteUnregisteredLogValues(db, [entry]);
}

// ── امتداد محلي على الكتلة المشتركة (10-09-2026) ──
// الأصل كان بياخد `employee` و`type` **قيمة واحدة** لكل واحد. معيار الجداول
// (data-table-standard بند ٢١) بيفرض إن كل فلاتر أي جدول تبقى اختيار متعدد،
// والسجل جدول — فالقيمة الواحدة كانت بتخلي المعيار مستحيل التنفيذ، وبتدفع
// ناحية الفلترة في المتصفح: صف «النتائج» بيعدّ الصفحة مش القاعدة، والصفحة
// التانية بتيجي بلا فلترة، والتصدير بينزّل غير المفلتر — كله في السكوت.
// الأسماء المفردة لسه مقبولة للتوافق الرجعي.
function buildLogFilterSQL(select, {
  tool      = null,
  employee  = null, employees = null,
  type      = null, types     = null,
  search    = null,
  dateFrom  = null, dateTo    = null,
} = {}) {
  let sql = `${select} FROM logs WHERE type NOT IN ('login','logout')`;
  const b = [];

  const emps = Array.isArray(employees) && employees.length ? employees : (employee ? [employee] : []);
  const typs = Array.isArray(types)     && types.length     ? types     : (type     ? [type]     : []);

  if (tool) { sql += ' AND tool = ?'; b.push(tool); }
  if (emps.length) { sql += ` AND employee IN (${emps.map(() => '?').join(',')})`; b.push(...emps); }
  if (typs.length) { sql += ` AND type IN (${typs.map(() => '?').join(',')})`;     b.push(...typs); }
  if (search) { sql += ' AND (sku LIKE ? OR notes LIKE ?)'; b.push(`%${search}%`, `%${search}%`); }
  // ⚠️ المقارنة على أول ١٠ حروف من timestamp — يعني بتاريخ **UTC** المخزّن،
  // بينما العرض بتوقيت القاهرة. فرق الساعتين/التلاتة ممكن يحط عملية بعد ٩
  // مساءً بالقاهرة في يوم UTC اللي بعده. مقبول لفلتر بالأيام — بس مكتوب.
  if (dateFrom) { sql += ' AND substr(timestamp, 1, 10) >= ?'; b.push(dateFrom); }
  if (dateTo)   { sql += ' AND substr(timestamp, 1, 10) <= ?'; b.push(dateTo); }

  return { sql, b };
}

// ⚠️ قائمة **مقفولة** — القيمة جاية من العميل وبتتلزق في نص SQL مباشرةً
//    (ORDER BY مابيقبلش bind). أي قيمة بره القايمة بترجع للافتراضي بدون خطأ.
// ⚠️ المفاتيح لازم تطابق `data-sort-key` في الواجهة **حرفيًا** — مفتاح مش في
//    القايمة بيرجع للافتراضي في صمت، فالعمود يبان إنه اترتّب وهو مااترتّبش.
const LOG_SORT_COLUMNS = {
  date: 'timestamp', time: 'timestamp', type: 'type', sku: 'sku',
  before: 'value_before', after: 'value_after', delta: 'delta',
};

function orderByClause(sortBy, sortDir) {
  const col = LOG_SORT_COLUMNS[String(sortBy || '')] || 'timestamp';
  const dir = String(sortDir || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  // 🔴 كاسر تعادل إلزامي: من غيره صفوف نفس القيمة بترتيب عشوائي بين الصفحات،
  //    والصف الواحد ممكن يظهر في صفحتين **أو مايظهرش خالص**.
  return col === 'timestamp' ? ` ORDER BY timestamp ${dir}`
                             : ` ORDER BY ${col} ${dir}, timestamp DESC`;
}

async function getLogs(db, { limit = 100, offset = 0, sortBy = null, sortDir = null, ...filters } = {}) {
  const { sql, b } = buildLogFilterSQL('SELECT *', filters);
  const q = sql + orderByClause(sortBy, sortDir) + ' LIMIT ? OFFSET ?';
  return (await db.prepare(q)
    .bind(...b, Math.min(Number(limit) || 100, 100), Math.max(Number(offset) || 0, 0)).all()).results;
}

async function getLogsCount(db, filters = {}) {
  const { sql, b } = buildLogFilterSQL('SELECT COUNT(*) as total', filters);
  const row = await db.prepare(sql).bind(...b).first();
  return row?.total ?? 0;
}

async function getLogsExport(db, filters = {}) {
  const { sql, b } = buildLogFilterSQL('SELECT *', filters);
  const q = sql + ' ORDER BY timestamp DESC LIMIT ?';
  return (await db.prepare(q).bind(...b, LOG_EXPORT_MAX).all()).results;
}

// ── §HELPERS::logParamsFrom ──
// بيقرا فلاتر السجل من الـ query string — CSV للقوايم (types=synced,sku_mismatch).
// ⚠️ الفاصل فاصلة في الطرفين. قيم الـ type هنا كلها مفاتيح إنجليزية بلا فواصل،
// فمفيش خطر انقسام — لو اتضاف نوع فيه فاصلة يومًا ما لازم الفاصل يتغيّر في
// الواجهة والـ Worker **مع بعض**.
function logParamsFrom(url, tool) {
  const csv = (k) => (url.searchParams.get(k) || '').split(',').map(v => v.trim()).filter(Boolean);
  const employees = csv('employees'), types = csv('types');
  return {
    tool,
    employees: employees.length ? employees : null,
    employee:  url.searchParams.get('employee') || null,
    types:     types.length ? types : null,
    type:      url.searchParams.get('type')     || null,
    search:    url.searchParams.get('search')   || null,
    dateFrom:  url.searchParams.get('dateFrom') || null,
    dateTo:    url.searchParams.get('dateTo')   || null,
  };
}

// ══════════════════════════════════════════════════════
// §LOG-DELETE — مسح صفوف السجل المحددة (v3.6.0)
// ══════════════════════════════════════════════════════
// 🔴 جدول `logs` **مشترك بين كل أدوات الستاك** — فكل DELETE مقيّد بـ `tool = TOOL_NAME`
//    من الكود (مش من العميل)، و`login`/`logout` مستثنيين دايمًا. مفيش مسار بيمسح
//    بدون tool. وضع واحد بس: ids (المحدد) — الواجهة مفيهاش «مسح بالفلتر».
// ⚠️ مفيش تراجع — كل عملية بتسيب صف تدقيق `logs_deleted` بالعدد والموظف.
const LOG_DELETE_ID_MAX = 500;   // الصفحة 100 صف، فده هامش أمان
const LOG_DELETE_CHUNK  = 90;    // حد D1 = 100 bind parameter في الاستعلام الواحد

async function deleteLogsByIds(db, tool, ids) {
  let deleted = 0;
  for (let i = 0; i < ids.length; i += LOG_DELETE_CHUNK) {
    const part = ids.slice(i, i + LOG_DELETE_CHUNK);
    const res = await db.prepare(
      `DELETE FROM logs WHERE tool = ? AND type NOT IN ('login','logout') AND id IN (${part.map(() => '?').join(',')})`
    ).bind(tool, ...part).run();
    deleted += res.meta?.changes ?? 0;
  }
  return deleted;
}

// ══════════════════════════════════════════════════════
// END SHARED BLOCK
// ══════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════
// §SHOPIFY
// ══════════════════════════════════════════════════════
// ── §SHOPIFY::getAccessToken ──
// التوكن متخزّن على مستوى الـ isolate. من غير الكاش ده كل تسليمة ويبهوك
// كانت بتعمل نداء OAuth كامل قبل أي شغل مفيد — نداء شبكة زايد على كل حدث
// مخزون في المتجر، وده أكبر مصدر تأخير في المسار ده.
// الكاش آمن لأنه ما بيتشاركش بين حسابات: الـ Worker ده ليه CLIENT_ID واحد.
let cachedToken = null; // { token, expiresAt }

function requireEnv(env, names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new Error(`متغيّرات ناقصة في الـ Worker: ${missing.join(', ')}`);
}

// §SHOPIFY::getAccessToken — التوكن والـ throttle bucket مشتركين بين كل Workers الستاك
// (نفس الـ Custom App) فالفشل العابر لازم يتعافى (worker-builder Step 5A ⑯ ②).
// ⚠️ هنا مسار ويبهوك (ميزانية ~٥ ثواني) فالـ backoff قصير عن قصد.
// الاسم OAUTH_MAX_ATTEMPTS مقصود — وصفة الجرد بتدوّر عليه.
const OAUTH_MAX_ATTEMPTS = 3;

async function getAccessToken(env, { force = false } = {}) {
  requireEnv(env, ['SHOP_DOMAIN', 'CLIENT_ID', 'CLIENT_SECRET']);
  if (!force && cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token;

  const shopDomain = env.SHOP_DOMAIN.replace(/\/$/, '');
  let lastErr = null;
  for (let attempt = 1; attempt <= OAUTH_MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: env.CLIENT_ID,
          client_secret: env.CLIENT_SECRET,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) {
        cachedToken = null;
        const retriable = res.status === 429 || res.status >= 500;
        lastErr = new Error(`OAuth failed: ${res.status} ${JSON.stringify(data)}`);
        if (retriable && attempt < OAUTH_MAX_ATTEMPTS) { await new Promise(r => setTimeout(r, 300 * attempt)); continue; }
        throw lastErr;
      }
      // هامش دقيقة قبل الانتهاء الحقيقي — عشان ما نستخدمش توكن بيموت أثناء النداء.
      const ttlMs = Number.isFinite(data.expires_in)
        ? Math.max(60_000, data.expires_in * 1000 - 60_000)
        : 30 * 60 * 1000;
      cachedToken = { token: data.access_token, expiresAt: Date.now() + ttlMs };
      return data.access_token;
    } catch (e) {
      lastErr = e;
      if (attempt < OAUTH_MAX_ATTEMPTS && !/^OAuth failed/.test(e.message)) { await new Promise(r => setTimeout(r, 300 * attempt)); continue; }
      throw lastErr;
    }
  }
  throw lastErr || new Error('OAuth: unknown failure');
}

// ── §SHOPIFY::shopifyGQL ──
// بياخد التوكن بنفسه (من الكاش) وبيعيد المحاولة مرة واحدة لو التوكن المكاشد
// اتلغى (401). كمان بيتحقق من حالة الـ HTTP قبل قراءة الـ JSON: من غير كده،
// أي رد مش-JSON (429/502 وصفحة HTML) بيرمي "Unexpected token <" — رسالة
// بتخفي السبب الحقيقي في السجل.
// ⑮ تكلفة الاستعلام — للقياس بس (صفر اعتماد من الواجهة)
let _lastThrottle  = null;
let _lastQueryCost = null;

async function shopifyGQL(env, query, variables = {}, { retryOn401 = true, throttleTries = 0 } = {}) {
  const shopDomain = env.SHOP_DOMAIN.replace(/\/$/, '');
  const token = await getAccessToken(env);
  const res = await fetch(`https://${shopDomain}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });

  if (res.status === 401 && retryOn401) {
    cachedToken = null;
    await getAccessToken(env, { force: true });
    return shopifyGQL(env, query, variables, { retryOn401: false, throttleTries });
  }
  if (!res.ok) {
    throw new Error(`Shopify HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }

  const data = await res.json();
  if (data.errors) {
    // THROTTLED = ميزانية التكلفة المشتركة بين الـ Workers خلصت لحظيًا — إعادة محاولة قصيرة
    const throttled = Array.isArray(data.errors) && data.errors.some(e => e?.extensions?.code === 'THROTTLED');
    if (throttled && throttleTries < 2) {
      await new Promise(r => setTimeout(r, 600 * (throttleTries + 1)));
      return shopifyGQL(env, query, variables, { retryOn401, throttleTries: throttleTries + 1 });
    }
    throw new Error('GraphQL error: ' + JSON.stringify(data.errors));
  }
  const cost = data.extensions?.cost;
  if (cost) {
    if (cost.throttleStatus) _lastThrottle = cost.throttleStatus;
    _lastQueryCost = { requested: cost.requestedQueryCost ?? null, actual: cost.actualQueryCost ?? null };
  }
  return data.data;
}

// ─── §DIAG::shopifyApp — سطرين إلزاميين في `?action=diag` (worker-builder Step 5A ⑨ · v4.6.0) ───
// ① أنهي Custom App الـ Worker واخد منه صلاحياته ② الإصدار المطلوب ↔ اللي شوبيفاي نفّذت بيه فعلًا.
// منسوخة من `templates/worker-skeleton.js` كما هي — مستقلة بنداءها، ومابترميش: الفشل سطر أحمر لوحده.
async function diagShopifyApp(env, token, apiVersion) {
  const A = 'تطبيق شوبيفاي (Custom App)', V = 'شوبيفاي API version';
  try {
    const resp = await fetch(`https://${env.SHOP_DOMAIN}/admin/api/${apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query: '{ currentAppInstallation { app { title apiKey } } }' }),
    });
    const served = resp.headers.get('X-Shopify-API-Version');
    const version = {
      ok: served === apiVersion, label: V,
      detail: served
        ? `المطلوب ${apiVersion} · الفعلي ${served}` + (served === apiVersion ? '' : ' — الأداة شغّالة على إصدار غير المكتوب في الكود')
        : `المطلوب ${apiVersion} · شوبيفاي ما رجّعتش الهيدر X-Shopify-API-Version`,
    };
    const data = await resp.json().catch(() => null);
    const app = data?.data?.currentAppInstallation?.app;
    const why = data?.errors?.map?.(e => e.message).join(' | ') || `HTTP ${resp.status}`;
    return [
      { ok: !!app?.title, label: A, detail: app?.title ? `${app.title} · Client ID ${app.apiKey}` : `تعذّر — ${why}` },
      version,
    ];
  } catch (e) {
    return [{ ok: false, label: A, detail: e.message }, { ok: false, label: V, detail: `المطلوب ${apiVersion} · ${e.message}` }];
  }
}

// ℹ️ v3.7.0: `lookupVariantByInventoryItem` (نداء GraphQL لكل حدث) اتشالت — payload `products/update`
//    فيه الـ sku و variant id و inventory_item_id و wordpress_variation_id والكمية، فمفيش lookup خالص.

// ══════════════════════════════════════════════════════
// §WOOCOMMERCE
// ══════════════════════════════════════════════════════
// ⚠️ v3.3.0: الويبهوك والشاملة بيستخدموا **endpoint الدفعات** بس (variation-stocks) —
// نداء واحد لكل حدث بدل GET + POST. التحقق (SKU+GTIN) والكتابة على سيرفر ووردبريس.
// الـ endpoints القديمة (variation-stock/{id}) لسه موجودة على الموقع بس الـ Worker مابينادهاش.
// ── §WOOCOMMERCE::wcBatchUpdateStock — endpoint الدفعات (v3.2.0 · الويبهوك من v3.3.0) ──
// POST /wp-json/ecommoda/v1/variation-stocks   (الشاملة بدفعات ≤٢٠ · الويبهوك بعنصر واحد)
//   body : { items: [{ variation_id, expected_sku, expected_gtin, quantity }] }  (≤ ٥٠، الـ Worker بيبعت ٢٠)
//   reply: { success, summary, results[] } — **بنفس ترتيب المدخلات** (+ index)
//          status: updated | unchanged | sku_mismatch | gtin_mismatch | not_found | bad_request | save_failed
//          (HTTP 200 حتى لو فيه items فاشلة — الفشل الجزئي مش خطأ HTTP)
// السيرفر بيعمل triple-check (SKU + GTIN) ويكتب، فمفيش GET-ثم-POST لكل variant:
// ٤٠ variant = نداءين بدل ٨٠، وحدث الويبهوك = نداء واحد بدل ٢ (woocommerce-sync-helper Step 3.5 قاعدة ٦).
// الكود: wordpress/variation-stocks-snippet.php
class RateLimitError extends Error {
  constructor(retryAfterSec) {
    super('WP rate-limited (429)');
    this.name = 'RateLimitError';
    this.retryAfterSec = retryAfterSec;   // null لو Retry-After غايب
  }
}

// 52x/5xx/شبكة/timeout = الموقع مش متاح لحظيًا. httpStatus=null لفشل الشبكة والـ timeout.
class WpUnavailableError extends Error {
  constructor(httpStatus, detail) {
    super(httpStatus ? `WP batch failed: ${httpStatus} ${detail || ''}`.trim() : `WP batch: فشل شبكة/timeout — ${detail || ''}`.trim());
    this.name = 'WpUnavailableError';
    this.httpStatus = httpStatus;
  }
}

// نداء دفعات واحد لأي route من routes الدفعات (variation-stocks · product-status): نفس معالجة الأخطاء بالحرف
// (429 فاضي → RateLimitError · 52x/5xx/شبكة/timeout → WpUnavailableError · غير كده = خطأ عادي بيتسجّل).
async function wpBatchPost(env, route, items, snippetFile) {
  let res, text;
  try {
    res = await fetch(
      `${String(env.WP_BASE_URL).replace(/\/$/, '')}/wp-json/ecommoda/v1/${route}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EcomModa-Secret': env.WP_SYNC_SECRET },
        body: JSON.stringify({ items }),
        signal: AbortSignal.timeout(WP_FETCH_TIMEOUT_MS),
      }
    );
    text = await res.text();
  } catch (e) {
    throw new WpUnavailableError(null, e?.message || String(e));
  }
  if (WP_UNAVAILABLE_STATUSES.has(res.status)) throw new WpUnavailableError(res.status, text.slice(0, 120));
  if (res.status === 429) {
    // 429 بجسم **فاضي** = سقف الاستضافة (اتقفل قبل ما PHP يشتغل) → circuit breaker.
    // 429 بجسم JSON = حاجة تانية (بلجن/ووكومرس) → خطأ عادي، مش rate limit.
    if (!text.trim()) {
      const ra = parseInt(res.headers.get('Retry-After') || '', 10);
      throw new RateLimitError(Number.isFinite(ra) ? ra : null);
    }
    throw new Error(`WP batch failed: 429 ${text.slice(0, 300)}`);
  }
  if (res.status === 404) {
    let code = '';
    try { code = (JSON.parse(text) || {}).code || ''; } catch { /* مش JSON */ }
    if (code === 'rest_no_route' || code === 'rest_not_found') {
      throw new Error(`endpoint الدفعات (${route}) مش موجود على WordPress — السنيپت لسه ما اتلصقش (wordpress/${snippetFile})`);
    }
  }
  if (!res.ok) throw new Error(`WP batch failed: ${res.status} ${text.slice(0, 300)}`);
  let body;
  try { body = JSON.parse(text); }
  catch { throw new Error(`WP batch: رد مش JSON — ${text.slice(0, 200)}`); }
  if (!body || !Array.isArray(body.results)) throw new Error('WP batch: الرد من غير results[]');
  return body;
}

const wcBatchUpdateStock = (env, items) => wpBatchPost(env, 'variation-stocks', items, 'variation-stocks-snippet.php');

// ── §WOOCOMMERCE::wcSetProductStatus — «مسودة لو كل المقاسات ٠» (v3.7.0) ──
// POST /wp-json/ecommoda/v1/product-status
//   body : { items: [{ product_id, variation_ids[], status:'draft', require_zero_stock:true }] }
//   reply: { success, summary, results[] } بنفس ترتيب المدخلات
//          status: drafted | unchanged | not_found | variation_mismatch | stock_not_zero | bad_request | save_failed
// السيرفر بيتحقق إن المقاسات تابعة للمنتج ده فعلًا، وإن **كل** مقاسات المنتج على الموقع كميتها ≤ ٠، وإن المنتج
// منشور (publish) — غير كده مابيلمسوش. الكود: wordpress/product-status-snippet.php
const wcSetProductStatus = (env, items) => wpBatchPost(env, WP_PRODUCT_STATUS_ROUTE, items, 'product-status-snippet.php');

// ══════════════════════════════════════════════════════
// §ORDERING-GUARD
// جدول حالة صغير — مش جدول mapping (مفيش SKU/variant اتخزن هنا،
// لسه بيتم الـ lookup اللحظي زي ما هو). الهدف الوحيد: منع حدث
// قديم (وصل متأخر بسبب إعادة إرسال) من الكتابة فوق قيمة أحدث،
// لأن Shopify مش بتضمن ترتيب تسليم الويبهوكات.
//
// شغّل مرة واحدة في D1 Console قبل أول استخدام (سطر واحد، من
// غير أي تعليقات -- جوه الاستعلام نفسه):
//
// CREATE TABLE IF NOT EXISTS wp_stock_sync_state (inventory_item_id TEXT PRIMARY KEY, last_triggered_at TEXT, updated_at TEXT);
// ══════════════════════════════════════════════════════

// ── §ORDERING-GUARD::claimIfNewer ──
// عملية atomic واحدة (INSERT .. ON CONFLICT .. WHERE): لو مفيش سطر
// لنفس الـ inventory_item_id بيتعمله INSERT عادي. لو موجود، التحديث
// بيحصل بس لو triggered_at الجديد أحدث من المخزّن — لو الشرط فشل،
// UPDATE مبيحصلش وres.meta.changes بترجع 0، يعني الحدث ده قديم
// ولازم يتجاهل. مفيش سباق ممكن بين تسليمتين متزامنتين لنفس الـ variant
// لأنها استعلام SQL واحد ذري، مش قراءة ثم كتابة منفصلين.
async function claimIfNewer(db, inventoryItemId, triggeredAt) {
  const now = new Date().toISOString();
  // القراءة دي **مش** جزء من الذرّية — الحجز نفسه لسه استعلام واحد تحت.
  // الغرض منها بس إننا نعرف القيمة القديمة عشان نقدر نرجّعها لو الحدث فشل
  // فشل مؤقّت (راجع releaseClaim).
  const prev = await db.prepare(
    'SELECT last_triggered_at FROM wp_stock_sync_state WHERE inventory_item_id = ?'
  ).bind(inventoryItemId).first();

  const res = await db.prepare(`
    INSERT INTO wp_stock_sync_state (inventory_item_id, last_triggered_at, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(inventory_item_id) DO UPDATE SET
      last_triggered_at = excluded.last_triggered_at,
      updated_at        = excluded.updated_at
    WHERE excluded.last_triggered_at > wp_stock_sync_state.last_triggered_at
  `).bind(inventoryItemId, triggeredAt, now).run();

  return {
    claimed: (res.meta?.changes ?? 0) > 0,
    previousTriggeredAt: prev?.last_triggered_at ?? null,
  };
}

// ── §ORDERING-GUARD::releaseClaim ──
// الحجز بيتقدّم **قبل** الشغل الفعلي (لازم كده — الذرّية هي اللي بتمنع
// السباق). لو الشغل فشل بعدين فشل مؤقّت (WooCommerce واقع، Shopify رجّع
// خطأ)، الحالة بتفضل متقدّمة على حدث ما اتنفّذش — وأي إعادة تسليم لنفس
// الحدث بنفس الـ triggered_at بترجع stale_event_skipped، فالفرصة بتضيع نهائيًا.
// الإرجاع هنا compare-and-set: بيرجّع القيمة القديمة **بس** لو اللي متخزّن
// لسه هو حجزنا إحنا — عشان ما ندوسش على حدث أحدث سبقنا في الوقت ده.
// القيمة الفاضية '' مقصودة بدل NULL: `x > NULL` في SQLite بترجع NULL
// (falsy)، يعني صف بـ NULL مش هيتحجز تاني أبدًا.
async function releaseClaim(db, inventoryItemId, triggeredAt, previousTriggeredAt) {
  await db.prepare(`
    UPDATE wp_stock_sync_state
    SET last_triggered_at = ?, updated_at = ?
    WHERE inventory_item_id = ? AND last_triggered_at = ?
  `).bind(previousTriggeredAt ?? '', new Date().toISOString(), inventoryItemId, triggeredAt).run();
}

// ══════════════════════════════════════════════════════
// §NOT-LINKED-THROTTLE (v3.5.0) — صف not_linked_yet واحد لكل variant كل ٢٤ ساعة
// ══════════════════════════════════════════════════════
// ليه: ~٢٬٧٠٠ صف/شهر (٥٦٩ variant مختلف بس) بتغرق السجل — الصف التاني لنفس الـ variant في نفس اليوم
// مابيضيفش معلومة. القرار: مرة كل ٢٤ ساعة من **آخر صف اتسجّل** (مش يوم تقويمي).
// المكان: عمود last_unlinked_logged_at في wp_stock_sync_state (نفس المفتاح inventory_item_id) —
// ذرّي (INSERT .. ON CONFLICT .. WHERE) فتسليمتين متزامنتين مايسجّلوش صفّين. الكاش في الذاكرة
// ماينفعش: كل isolate ليه ذاكرته وبتتمسح مع أي نشر.
// الجدول اتعمل يدويًا في D1 من قبل، فالعمود بيتضاف تلقائيًا مرة لكل isolate (PRAGMA ثم ALTER).
// 🔴 أي فشل هنا = **نسجّل الصف** (fail-open) — الخنق تحسين، مش سبب نفقد معلومة.
const NOT_LINKED_LOG_INTERVAL_MS = 24 * 60 * 60 * 1000;
let stateColumnsReady = false;

// أعمدة إضافية على wp_stock_sync_state بتتضاف تلقائيًا مرة لكل isolate (PRAGMA ثم ALTER):
//   last_unlinked_logged_at (v3.5.0) — خنق not_linked_yet
//   last_synced_quantity    (v3.7.0) — كاش «آخر كمية زامنّاها» لكل variant (ولكل منتج بمفتاح product:<id>)
async function ensureStateColumns(db) {
  if (stateColumnsReady) return;
  const { results } = await db.prepare('PRAGMA table_info(wp_stock_sync_state)').all();
  const have = new Set((results || []).map((c) => c.name));
  for (const [col, type] of [['last_unlinked_logged_at', 'TEXT'], ['last_synced_quantity', 'INTEGER']]) {
    if (have.has(col)) continue;
    await db.prepare(`ALTER TABLE wp_stock_sync_state ADD COLUMN ${col} ${type}`).run()
      .catch(async (e) => {   // سباق: isolate تاني ضافه في نفس اللحظة
        if (!/duplicate column/i.test(String(e?.message || e))) throw e;
      });
  }
  stateColumnsReady = true;
}

// true = سجّل الصف الدلوقتي (وحجزنا الفترة) · false = اتسجّل خلال آخر ٢٤ ساعة، اتخطّى
async function shouldLogNotLinked(db, inventoryItemId, now = Date.now()) {
  try {
    await ensureStateColumns(db);
    const iso = new Date(now).toISOString();
    const cutoff = new Date(now - NOT_LINKED_LOG_INTERVAL_MS).toISOString();
    const res = await db.prepare(`
      INSERT INTO wp_stock_sync_state (inventory_item_id, last_triggered_at, updated_at, last_unlinked_logged_at)
      VALUES (?, '', ?, ?)
      ON CONFLICT(inventory_item_id) DO UPDATE SET last_unlinked_logged_at = excluded.last_unlinked_logged_at
      WHERE wp_stock_sync_state.last_unlinked_logged_at IS NULL
         OR wp_stock_sync_state.last_unlinked_logged_at < ?
    `).bind(inventoryItemId, iso, iso, cutoff).run();
    return (res.meta?.changes ?? 0) > 0;
  } catch {
    return true;
  }
}

// ══════════════════════════════════════════════════════
// §SYNCED-CACHE (v3.7.0) — «آخر كمية زامنّاها» لكل variant (+ لكل منتج بمفتاح product:<id>)
// ══════════════════════════════════════════════════════
// ليه: `products/update` بيضرب مع **أي** تعديل على المنتج (عنوان/صورة/سعر)، فمن غير كاش كل تعديل = نداء ووردبريس
// (والتعديل الجماعي على مئات المنتجات بيكسر سقف الـ 429 المشترك مع Price-Sync). الكاش بيتخطّى الـ variant اللي
// كميته ماتغيّرتش من آخر مزامنة ناجحة — من غير نداء ومن غير صف.
// ⚠️ الكاش = **آخر قيمة زامنّاها** مش القيمة الفعلية على WooCommerce. اللي بيكتبه: نجاح الكتابة (updated/unchanged)
//    في الويبهوك والشاملة وإعادة الطابور — لو الشاملة كتبت ٦ والكاش لسه ٥ فحدث لاحق بـ ٥ كان هيتخطّى غلط.
// 🔴 fail-open: أي فشل في القراءة = نعتبر كل حاجة اتغيّرت (نزامن)، وأي فشل في الكتابة = بس الكاش بيفضل قديم.
async function readSyncedQuantities(db, keys) {
  const out = new Map();
  if (!keys.length) return out;
  await ensureStateColumns(db);
  for (let i = 0; i < keys.length; i += 90) {   // حد D1: ١٠٠ متغيّر في الاستعلام
    const chunk = keys.slice(i, i + 90);
    const { results } = await db.prepare(
      `SELECT inventory_item_id, last_synced_quantity FROM wp_stock_sync_state WHERE inventory_item_id IN (${chunk.map(() => '?').join(',')})`
    ).bind(...chunk).all();
    for (const r of results || []) {
      if (r.last_synced_quantity !== null && r.last_synced_quantity !== undefined) out.set(String(r.inventory_item_id), Number(r.last_synced_quantity));
    }
  }
  return out;
}

async function writeSyncedQuantity(db, key, quantity) {
  try {
    await ensureStateColumns(db);
    await db.prepare(`
      INSERT INTO wp_stock_sync_state (inventory_item_id, last_triggered_at, updated_at, last_synced_quantity)
      VALUES (?, '', ?, ?)
      ON CONFLICT(inventory_item_id) DO UPDATE SET
        last_synced_quantity = excluded.last_synced_quantity,
        updated_at           = excluded.updated_at
    `).bind(String(key), new Date().toISOString(), quantity).run();
  } catch (e) { console.error('[writeSyncedQuantity FAILED]', key, e?.message || e); }
}

// ══════════════════════════════════════════════════════
// §RETRY-QUEUE — طابور إعادة الويبهوك المرفوض بـ 429 (v3.3.0)
// ══════════════════════════════════════════════════════
// ليه: ووردبريس بيرفض بـ 429 (سقف الاستضافة المشترك ≈ ٣٠ نداء/دقيقة) في لحظات الضغط، وشوبيفاي
// مابتعيدش التسليمة بعد الـ 200 — فالاستوك كان بيفضل قديم لحد ما الـ variant يتحرّك تاني.
// إزاي: الحدث المرفوض بيتحفظ هنا (صف واحد لكل inventory_item_id — الأحدث بيكسب)، والـ Cron
// (كل ١٥ دقيقة) بيبعت اللي متراكم **بنداء دفعات واحد**. الصف بيتمسح لما ياخد نتيجة نهائية.
//
// الجدول بيتعمل تلقائيًا (CREATE TABLE IF NOT EXISTS مرة لكل isolate) — ولو حبيت تعمله بإيدك:
// CREATE TABLE IF NOT EXISTS wp_stock_sync_retry (inventory_item_id TEXT PRIMARY KEY, variation_id TEXT NOT NULL, variant_id TEXT NOT NULL, sku TEXT, quantity INTEGER NOT NULL, triggered_at TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, first_queued_at TEXT NOT NULL, last_error TEXT, source TEXT, updated_at TEXT NOT NULL);
//
// 🔴 حارس الترتيب شغّال هنا كمان: الحجز (claim) بيفضل متحجوز طول ما الحدث في الطابور. وقت التفريغ، لو
//    wp_stock_sync_state فيها طابع أحدث من طابع الصف ⇒ حدث أحدث اتعالج بعده ⇒ الصف بيتشال
//    (stale_event_skipped) ومابيكتبش قيمة قديمة فوق أحدث.
const RETRY_TABLE_SQL = 'CREATE TABLE IF NOT EXISTS wp_stock_sync_retry (inventory_item_id TEXT PRIMARY KEY, variation_id TEXT NOT NULL, variant_id TEXT NOT NULL, sku TEXT, quantity INTEGER NOT NULL, triggered_at TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, first_queued_at TEXT NOT NULL, last_error TEXT, source TEXT, updated_at TEXT NOT NULL)';
let retryTableReady = false;

async function ensureRetryTable(db) {
  if (retryTableReady) return;
  await db.prepare(RETRY_TABLE_SQL).run();
  retryTableReady = true;
}

// بيرجّع { queued, replaced } — replaced = الصف الأقدم اللي اتبدّل (عشان يتسجّل له stale_event_skipped).
// queued=false ⇒ فيه صف أحدث متخزّن أصلًا (الحدث ده أقدم) ⇒ المنادي يسجّله stale.
async function enqueueRetry(db, e) {
  await ensureRetryTable(db);
  const prev = await db.prepare(
    'SELECT triggered_at, sku FROM wp_stock_sync_retry WHERE inventory_item_id = ?'
  ).bind(e.inventoryItemId).first();
  const now = new Date().toISOString();
  const res = await db.prepare(`
    INSERT INTO wp_stock_sync_retry
      (inventory_item_id, variation_id, variant_id, sku, quantity, triggered_at, claimed, attempts,
       first_queued_at, last_error, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    ON CONFLICT(inventory_item_id) DO UPDATE SET
      variation_id = excluded.variation_id, variant_id = excluded.variant_id, sku = excluded.sku,
      quantity = excluded.quantity, triggered_at = excluded.triggered_at, claimed = excluded.claimed,
      attempts = 0, first_queued_at = excluded.first_queued_at, last_error = excluded.last_error,
      source = excluded.source, updated_at = excluded.updated_at
    WHERE excluded.triggered_at >= wp_stock_sync_retry.triggered_at
  `).bind(
    e.inventoryItemId, String(e.variationId), String(e.variantId), e.sku ?? null, e.quantity,
    e.triggeredAt, e.claimed ? 1 : 0, now, e.lastError ? String(e.lastError).slice(0, 300) : null,
    JSON.stringify(e.source || {}), now
  ).run();
  const queued = (res.meta?.changes ?? 0) > 0;
  return { queued, replaced: queued && prev ? prev : null };
}

const retryDelete = (db, id, triggeredAt) => db.prepare(
  'DELETE FROM wp_stock_sync_retry WHERE inventory_item_id = ? AND triggered_at = ?'
).bind(id, triggeredAt).run();

// ── §DRAFT::interpretDraftResult (v3.7.0) ──
// نتيجة item واحد من product-status → { entry, cache0, retryable, failed }. مشتركة بين الويبهوك وإعادة الطابور
// (نفس فكرة applyStockBatchResult). c = { base, total, wpProductId, sku }.
//   entry     : صف السجل (أو null = مفيش صف — unchanged بيتحسب في الصف المضغوط)
//   cache0    : نكتب كاش المنتج = ٠ (المنتج بقى مسودة أو كان مش منشور أصلًا) ⇒ مفيش نداءات تانية على نفس الحالة
//   retryable : في طابور الإعادة بس — stock_not_zero معناها مقاسات لسه ماتزامنتش، فالصف يفضل
//   failed    : فشل حقيقي (الحجز يتفكّ في الويبهوك)
function interpretDraftResult(item, c) {
  const skipped = (reason, notes) => ({
    entry: {
      type: 'product_draft_skipped', sku: c.sku ?? null, valueAfter: c.total, notes,
      extra: { result: 'rejected', stage: 'write', ...c.base, reason, wcResult: item },
    },
    cache0: false, retryable: reason === 'stock_not_zero', failed: false,
  });
  switch (item?.status) {
    case 'drafted':
      return {
        entry: {
          type: 'product_drafted', sku: c.sku ?? null, valueAfter: c.total,
          notes: `كل مقاسات المنتج ٠ على شوبيفاي — اتحوّل لمسودة على WooCommerce (منتج ${c.wpProductId})`,
          extra: { result: 'success', stage: 'write', ...c.base, wcResult: item },
        },
        cache0: true, retryable: false, failed: false,
      };
    case 'unchanged':   // مش منشور أصلًا (مسودة/خاص/معلّق) — مابنلمسوش
      return { entry: null, cache0: true, retryable: false, failed: false };
    case 'stock_not_zero':
      return skipped('stock_not_zero', 'المسودة اتأجّلت: فيه مقاس على ووردبريس كميته لسه أكبر من ٠ (مقاس ماتزامنش أو مش مربوط بشوبيفاي) — المنتج فضل منشور');
    case 'variation_mismatch':
      return skipped('variation_mismatch', `المقاسات اللي شوبيفاي بعتتها مش تابعة لمنتج ووردبريس ${c.wpProductId} — راجع metafield custom.wordpress_id على المنتج — مفيش حاجة اتغيّرت`);
    case 'not_found':
      return skipped('not_found', `منتج ووردبريس ${c.wpProductId} مش موجود أو مش منتج متغيّر (variable) — راجع metafield custom.wordpress_id`);
    case 'bad_request':
    case 'save_failed':
      return {
        entry: {
          type: 'wp_update_failed', sku: c.sku ?? null, valueAfter: c.total,
          notes: `فشل تحويل المنتج لمسودة (${item.status}): ${item.message || ''}`,
          extra: { result: 'error', stage: 'write', ...c.base, wpStatus: item.status },
        },
        cache0: false, retryable: false, failed: true,
      };
    default:
      throw new Error(`status غير معروف من product-status: "${item?.status}"`);
  }
}

// ── §DRAFT::interpretPublishResult (v3.8.0) ── «رجع مخزون ⇒ نشر تاني». نفس شكل interpretDraftResult.
// cacheSet: نكتب كاش المنتج = الإجمالي (>٠) ⇒ مفيش محاولة نشر تانية على نفس الحالة. stock_zero = مقاسات الموقع لسه ماتزامنتش ⇒ retryable.
function interpretPublishResult(item, c) {
  const skipped = (reason, notes) => ({
    entry: {
      type: 'product_republish_skipped', sku: c.sku ?? null, valueAfter: c.total, notes,
      extra: { result: 'rejected', stage: 'write', ...c.base, reason, wcResult: item },
    },
    cacheSet: null, retryable: reason === 'stock_zero', failed: false,
  });
  switch (item?.status) {
    case 'published':
      return {
        entry: {
          type: 'product_republished', sku: c.sku ?? null, valueAfter: c.total,
          notes: `رجع مخزون للمنتج (إجمالي ${c.total}) — اتنشر تاني على WooCommerce (منتج ${c.wpProductId})`,
          extra: { result: 'success', stage: 'write', ...c.base, wcResult: item },
        },
        cacheSet: c.total, retryable: false, failed: false,
      };
    case 'unchanged':   // مش مسودة (منشور بالفعل/خاص/معلّق) — مابنلمسوش
      return { entry: null, cacheSet: c.total, retryable: false, failed: false };
    case 'not_drafted_by_sync': {
      const r = skipped('not_drafted_by_sync', `المنتج مسودة على الموقع بس مش من مزامنة المخزون (اتعمل مسودة يدوي أو قبل v3.8.0) — ماتنشرش تلقائي (منتج ${c.wpProductId})`);
      return { ...r, cacheSet: c.total };   // ماتتعادش على كل حدث
    }
    case 'stock_zero':
      return skipped('stock_zero', 'النشر اتأجّل: مفيش ولا مقاس على ووردبريس فيه مخزون لسه (مزامنة المقاسات ماوصلتش) — المنتج فضل مسودة');
    case 'variation_mismatch':
      return skipped('variation_mismatch', `المقاسات اللي شوبيفاي بعتتها مش تابعة لمنتج ووردبريس ${c.wpProductId} — راجع metafield custom.wordpress_id — مفيش حاجة اتغيّرت`);
    case 'not_found':
      return skipped('not_found', `منتج ووردبريس ${c.wpProductId} مش موجود أو مش منتج متغيّر (variable) — راجع metafield custom.wordpress_id`);
    case 'bad_request':
    case 'save_failed':
      return {
        entry: {
          type: 'wp_update_failed', sku: c.sku ?? null, valueAfter: c.total,
          notes: `فشل نشر المنتج تاني (${item.status}): ${item.message || ''}`,
          extra: { result: 'error', stage: 'write', ...c.base, wpStatus: item.status },
        },
        cacheSet: null, retryable: false, failed: true,
      };
    default:
      throw new Error(`status غير معروف من product-status: "${item?.status}"`);
  }
}

// واجهة موحّدة للمسودة/النشر: { entry, cacheValue (٠ للمسودة · الإجمالي للنشر · null = ماتكتبش), retryable, failed }
function interpretStatusResult(mode, item, c) {
  if (mode === 'publish') {
    const r = interpretPublishResult(item, c);
    return { entry: r.entry, cacheValue: r.cacheSet, retryable: r.retryable, failed: r.failed };
  }
  const r = interpretDraftResult(item, c);
  return { entry: r.entry, cacheValue: r.cache0 ? 0 : null, retryable: r.retryable, failed: r.failed };
}
// عنصر الطلب لـ product-status حسب الوضع
const statusItem = (mode, productId, variationIds) => mode === 'publish'
  ? { product_id: productId, variation_ids: variationIds, status: 'publish', require_in_stock: true }
  : { product_id: productId, variation_ids: variationIds, status: 'draft', require_zero_stock: true };

// صف الطابور لسه فاشل فشل عابر ⇒ attempts+1 من غير صف سجل جديد (ماتغرقش السجل كل ١٥ دقيقة)
const retryKeepRow = (db, row, lastError) => db.prepare(
  'UPDATE wp_stock_sync_retry SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE inventory_item_id = ? AND triggered_at = ?'
).bind(String(lastError || '').slice(0, 300), new Date().toISOString(), row.inventory_item_id, row.triggered_at).run();

// ── §RETRY-QUEUE::drainRetryQueue ── بيشتغل من الـ Cron. الطابور فاضي = SELECT واحد وخروج (صفر نداء لووردبريس).
// صفوف الطابور نوعين (v3.7.0): مقاس (inventory_item_id عادي) ⇒ نداء variation-stocks · مسودة منتج (مفتاح product:<id>)
// ⇒ نداء product-status **بعد** المقاسات في نفس الدورة (والسيرفر بيتأكد بنفسه إن كل المقاسات ٠ قبل ما يعمل مسودة).
async function drainRetryQueue(env, now = Date.now()) {
  await ensureRetryTable(env.DB);
  const { results } = await env.DB.prepare(
    'SELECT * FROM wp_stock_sync_retry ORDER BY first_queued_at ASC LIMIT ?'
  ).bind(RETRY_QUEUE_BATCH).all();
  const rows = results || [];
  const stats = { picked: rows.length, sent: 0, kept: 0, expired: 0, superseded: 0 };
  if (!rows.length) return stats;

  const pendingList = [];
  const draftList = [];
  for (const row of rows) {
    const isDraft = String(row.inventory_item_id).startsWith(PRODUCT_KEY_PREFIX);
    let src = {};
    try { src = JSON.parse(row.source || '{}') || {}; } catch { /* source مجرد تتبّع */ }
    const mode = isDraft && src.kind === 'publish' ? 'publish' : 'draft';
    const base = isDraft
      ? {
          origin: 'retry_queue', ...src, kind: mode, productId: src.productId ?? row.variant_id,
          wordpressProductId: Number(row.variation_id), productTotal: src.total ?? null,
          attempt: row.attempts + 1, queuedAt: row.first_queued_at, triggeredAt: row.triggered_at,
        }
      : {
          origin: 'retry_queue', ...src,
          inventoryItemId: row.inventory_item_id, variantId: row.variant_id,
          wordpressVariationId: row.variation_id, locationId: String(env.LOCATION_ID || ''),
          attempt: row.attempts + 1, queuedAt: row.first_queued_at, triggeredAt: row.triggered_at,
        };
    const rlog = (entry) => safeWriteLog(env.DB, { tool: TOOL_NAME, sku: row.sku, ...entry });

    // ① انتهت المحاولات أو عدّى عليه ٢٤ ساعة ⇒ فشل نهائي واضح (مش صمت)
    const ageMs = now - Date.parse(row.first_queued_at);
    if (row.attempts >= RETRY_MAX_ATTEMPTS || (Number.isFinite(ageMs) && ageMs > RETRY_MAX_AGE_MS)) {
      await rlog({
        type: 'wp_update_failed',
        valueAfter: row.quantity,
        notes: isDraft
          ? (mode === 'publish'
            ? `خلّصت محاولات الإعادة (${row.attempts}) أو عدّى ٢٤ ساعة في الطابور — المنتج ممكن يفضل مسودة على الموقع رغم رجوع المخزون (آخر خطأ: ${row.last_error || '—'}).`
            : `خلّصت محاولات الإعادة (${row.attempts}) أو عدّى ٢٤ ساعة في الطابور — المنتج ممكن يفضل منشور على الموقع رغم إن كل مقاساته ٠ (آخر خطأ: ${row.last_error || '—'}).`)
          : `خلّصت محاولات الإعادة (${row.attempts}) أو عدّى ٢٤ ساعة في الطابور — الاستوك على الموقع ممكن يكون قديم (آخر خطأ: ${row.last_error || '—'}). المزامنة الشاملة بتصلّحه.`,
        extra: { result: 'error', stage: 'write', ...base },
      });
      await retryDelete(env.DB, row.inventory_item_id, row.triggered_at);
      stats.expired++;
      continue;
    }

    // ② حدث أحدث اتعالج بعده ⇒ الصف ده قديم
    if (row.claimed) {
      const st = await env.DB.prepare(
        'SELECT last_triggered_at FROM wp_stock_sync_state WHERE inventory_item_id = ?'
      ).bind(row.inventory_item_id).first();
      if (st && st.last_triggered_at > row.triggered_at) {
        await rlog({
          type: 'stale_event_skipped',
          notes: isDraft
            ? (mode === 'publish' ? 'نشر المنتج' : 'مسودة المنتج') + ' كان في طابور الإعادة وبعدين اتعالج حدث أحدث لنفس المنتج — اتشال من الطابور من غير ما نغيّر حالة المنتج'
            : 'الحدث كان في طابور الإعادة وبعدين اتعالج حدث أحدث لنفس الـ variant — اتشال من الطابور من غير كتابة قيمة قديمة',
          extra: { result: 'rejected', stage: 'lookup', ...base },
        });
        await retryDelete(env.DB, row.inventory_item_id, row.triggered_at);
        stats.superseded++;
        continue;
      }
    }

    if (isDraft) { draftList.push({ row, src, base, rlog, mode }); continue; }

    // ③ جاهز للإرسال — نفس flushStockBatch بتاع الشاملة (نفس triple-check ونفس تحويل النتيجة لصف)
    const p = {
      variantId: row.variant_id, inventoryItemId: row.inventory_item_id, sku: row.sku,
      wordpressVariationId: row.variation_id, quantity: row.quantity, base,
      syncNote: `تمّت مزامنة المخزون بنجاح (إعادة من الطابور — المحاولة ${row.attempts + 1})`,
      retryLater: false, lastError: null,
      cacheDb: env.DB,   // نجاح الإعادة بيحدّث كاش «آخر كمية زامنّاها»
      // 429 أو أي خطأ عابر في النداء ⇒ الصف يفضل في الطابور (من غير صف سجل جديد كل دورة)
      log: async (entry) => {
        if (entry.type === 'rate_limited' || entry.type === 'wp_unavailable_queued' || entry.type === 'unexpected_error') {
          p.retryLater = true; p.lastError = entry.notes || entry.type; return true;
        }
        return rlog(entry);
      },
      release: async () => {},          // الحجز بيفضل — الصف نفسه هو الحدث
      wasLogged: () => true,
      row,
    };
    pendingList.push(p);
  }

  let flushed = { rateLimited: false };
  if (pendingList.length) {
    flushed = await flushStockBatch(env, pendingList);
    for (const p of pendingList) {
      if (p.retryLater) {
        await retryKeepRow(env.DB, p.row, p.lastError);
        stats.kept++;
      } else {
        await retryDelete(env.DB, p.row.inventory_item_id, p.row.triggered_at);
        stats.sent++;
      }
    }
  }

  if (draftList.length) {
    if (flushed.rateLimited) {
      // الموقع لسه رافض/واقع — مفيش نداء تاني عليه في نفس الدورة
      for (const d of draftList) { await retryKeepRow(env.DB, d.row, 'الموقع لسه رافض/واقع — المسودة اتأجّلت للدورة الجاية'); stats.kept++; }
    } else {
      if (pendingList.length) await sleep(WP_BATCH_GAP_MS);   // نداءين متتاليين مش متوازيين
      const valid = [], items = [];
      for (const d of draftList) {
        const vids = Array.isArray(d.src.variationIds) ? d.src.variationIds.map(toPositiveInt).filter(Boolean) : [];
        if (!vids.length || !toPositiveInt(d.row.variation_id)) {   // صف فاسد (مش المفروض يحصل) — نشيله بصف واضح
          await d.rlog({ type: 'wp_update_failed', notes: 'صف مسودة في الطابور من غير product_id أو variation_ids صالحة — اتشال', extra: { result: 'error', stage: 'write', ...d.base } });
          await retryDelete(env.DB, d.row.inventory_item_id, d.row.triggered_at);
          stats.expired++;
          continue;
        }
        valid.push(d);
        items.push(statusItem(d.mode, Number(d.row.variation_id), vids));
      }
      if (items.length) {
        let body = null, err = null;
        try { body = await wcSetProductStatus(env, items); } catch (e) { err = e; }
        for (let i = 0; i < valid.length; i++) {
          const d = valid[i];
          if (err || !body.results[i] || Number(body.results[i].product_id) !== Number(d.row.variation_id)) {
            await retryKeepRow(env.DB, d.row, err ? (err.message || String(err)) : 'رد product-status مش مطابق للمدخلات');
            stats.kept++;
            continue;
          }
          const r = interpretStatusResult(d.mode, body.results[i], { base: d.base, total: d.src.total ?? null, wpProductId: Number(d.row.variation_id), sku: null });
          if (r.retryable) { await retryKeepRow(env.DB, d.row, d.mode === 'publish' ? 'stock_zero — مقاسات الموقع لسه ماتزامنتش' : 'stock_not_zero — لسه فيه مقاس كميته > ٠ على الموقع'); stats.kept++; continue; }
          if (r.entry) await d.rlog(r.entry);
          if (r.cacheValue !== null) await writeSyncedQuantity(env.DB, d.row.inventory_item_id, r.cacheValue);
          await retryDelete(env.DB, d.row.inventory_item_id, d.row.triggered_at);
          stats.sent++;
        }
      }
    }
  }
  return stats;
}

// للواجهة (بطاقة «طابور الإعادة») — قراءة فقط. الجدول بيتعمل تلقائيًا لو لسه مش موجود.
async function getRetryQueueStatus(db, limit = 20) {
  await ensureRetryTable(db);
  const agg = await db.prepare(
    'SELECT COUNT(*) AS n, MIN(first_queued_at) AS oldest FROM wp_stock_sync_retry'
  ).first();
  const { results } = await db.prepare(
    'SELECT inventory_item_id, variation_id, variant_id, sku, quantity, attempts, first_queued_at, last_error FROM wp_stock_sync_retry ORDER BY first_queued_at ASC LIMIT ?'
  ).bind(limit).all();
  return {
    pending: agg?.n ?? 0,
    oldest: agg?.oldest ?? null,
    cron: '15min',
    maxAttempts: RETRY_MAX_ATTEMPTS,
    maxAgeHours: RETRY_MAX_AGE_MS / 3600000,
    rows: (results || []).map((r) => ({
      ...r,
      // v3.7.0: صف المسودة مفتاحه product:<id> (variation_id = رقم منتج ووردبريس)
      kind: String(r.inventory_item_id).startsWith(PRODUCT_KEY_PREFIX) ? 'draft' : 'stock',
    })),
  };
}

// ══════════════════════════════════════════════════════
// §HANDLER
// ══════════════════════════════════════════════════════
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const action = url.searchParams.get('action') || '';

    // 1. CORS Preflight — ALWAYS first
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCORS(request) });
    }

    // ─── §WEBHOOK ─── (Shopify هي اللي بتنادي المسار ده — من غير Bearer،
    // لأن شوبيفاي مبتبعتش Authorization أصلاً؛ التوقيع بييجي في
    // X-Shopify-Hmac-Sha256. 🔴 الفرع ده لازم يفضل **قبل** حارس
    // WORKER_SECRET تحت — أي إعادة ترتيب = كل تسليمة بترجع 401
    // والاستوك بيقف عن المزامنة بصمت.)
    //
    // فرع `?action=shopify_webhook` القديم اتشال (10-09-2026): الاشتراك
    // الوحيد اللي كان موجود على الداشبورد كان بيضرب `/webhook` بالفعل،
    // والاشتراك الجديد في Webhook Control Center مسجّل على `/webhook` كمان.
    if (url.pathname === '/webhook' && request.method === 'POST') {
      return handleShopifyWebhook(request, env, ctx);
    }

    // 2. WORKER_SECRET check — ALWAYS second (everything else in this Worker)
    // 🔴 حارس السر الغايب: من غيره غياب WORKER_SECRET بيخلّي الفحص "Bearer undefined" مقبول
    if (typeof env.WORKER_SECRET !== 'string' || !env.WORKER_SECRET.trim()) {
      return json({ ok: false, error: 'WORKER_SECRET غير مضبوط على الـ Worker — ضِفه من Settings → Variables وبعدها Promote', step: 'env' }, 500, request);
    }
    const auth = request.headers.get('Authorization');
    if (!auth || auth !== `Bearer ${env.WORKER_SECRET}`) {
      return json({ error: 'Unauthorized' }, 401, request);
    }

    try {
      // ─── §AUTH ────────────────────────────────────────────
      if (action === 'check_employee') {
        const username = url.searchParams.get('username');
        if (!username) return json({ ok: false, error: 'username مطلوب' }, 400, request);
        const result = await checkEmployee(env.DB, username);
        return json({ ok: true, ...result }, 200, request);
      }

      if (action === 'register_pin') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        const { username, pin } = await request.json().catch(() => ({}));
        if (!username || !pin) return json({ ok: false, error: 'username و pin مطلوبان' }, 400, request);
        await registerPin(env.DB, username, pin);
        return json({ ok: true }, 200, request);
      }

      if (action === 'verify_employee') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        const { username, pin } = await request.json().catch(() => ({}));
        if (!username || !pin) return json({ ok: false, error: 'username و pin مطلوبان' }, 400, request);
        const displayName = await verifyEmployee(env.DB, username, pin);
        if (!displayName) return json({ ok: false, error: 'PIN خطأ أو المستخدم غير موجود' }, 401, request);
        await writeLog(env.DB, { tool: TOOL_NAME, type: 'login', employee: username, notes: `دخول: ${displayName}` });
        return json({ ok: true, displayName }, 200, request);
      }

      if (action === 'log_logout') {
        const username = url.searchParams.get('username');
        if (username) {
          await writeLog(env.DB, { tool: TOOL_NAME, type: 'logout', employee: username, notes: `خروج: ${username.replace(/_/g, ' ')}` });
        }
        return json({ ok: true }, 200, request);
      }

      // ─── §BULK-SYNC ─────────────────────────────────────────
      // صفحة واحدة لكل نداء — الواجهة بتنده تاني بالـ cursor الراجع لحد hasMore:false.
      // 🔴 الأداة كانت «قراءة فقط» — ده أول endpoint كتابة بيتفعّل من الواجهة (قرار
      //    أحمد 21-11-2026). محمي بنفس WORKER_SECRET، والكتابة نفسها على
      //    WooCommerce بتعدّي على نفس triple-check بتاع الويبهوك.
      if (action === 'bulk_sync_all') {
        const cursor = url.searchParams.get('cursor') || null;
        const employee = url.searchParams.get('employee') || null;
        const result = await runBulkSyncPage(env, cursor, employee);
        return json({ ok: true, ...result }, 200, request);
      }

      // ── §DIAG — فحص ذاتي **بدون أي كتابة**. ⚠️ ممنوع يرجّع قيمة أي سر: أسماء وأطوال بس.
      //    الشكل المعتمد: مصفوفة [{ ok, label, detail }] (worker-builder Step 5A ⑨)
      if (action === 'diag') {
        const checks = [];
        const add = (ok, label, detail) => checks.push({ ok, label, detail });

        for (const k of ['WORKER_SECRET', 'CLIENT_ID', 'CLIENT_SECRET', 'WP_SYNC_SECRET']) {
          const v = env[k];
          const ok = typeof v === 'string' && v.trim().length > 0;
          add(ok, k, ok ? `مضبوط (${v.length} حرف)` : 'ناقص أو فاضي — ضِفه ثم Promote');
        }
        add(!!env.DB, 'DB (D1 binding)', env.DB ? 'موجود' : 'ناقص — راجع [[d1_databases]] في wrangler.toml');
        add(!!env.SHOP_DOMAIN, 'SHOP_DOMAIN', env.SHOP_DOMAIN || 'ناقص');
        add(!!env.WP_BASE_URL, 'WP_BASE_URL', env.WP_BASE_URL || 'ناقص');
        add(!!env.LOCATION_ID, 'LOCATION_ID',
          env.LOCATION_ID ? String(env.LOCATION_ID) : 'ناقص — حارس الموقع مقفول وأي موقع هيتزامن');
        add(true, 'envKeys', Object.keys(env).join(', '));
        add(true, 'Origin', request.headers.get('Origin') || '(بلا)');
        add(true, 'TOOL_VERSION', TOOL_VERSION);
        add(true, 'API_VERSION', API_VERSION);

        try {
          const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM logs WHERE tool = ?').bind(TOOL_NAME).first();
          add(true, 'D1 logs', `متصل — ${r?.n ?? 0} صف للأداة دي`);
        } catch (e) { add(false, 'D1 logs', `فشل: ${e.message}`); }
        try {
          const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM wp_stock_sync_state').first();
          add(true, 'D1 state table', `موجود — ${r?.n ?? 0} صف (ordering guard)`);
        } catch (e) { add(false, 'D1 state table', `فشل: ${e.message} — الـ ordering guard مش شغّال`); }

        try {
          const data = await shopifyGQL(env, '{ currentAppInstallation { accessScopes { handle } } }');
          const scopes = (data?.currentAppInstallation?.accessScopes || []).map(x => x.handle);
          add(true, 'Shopify OAuth', 'التوكن اتجاب بنجاح');
          add(scopes.includes('read_inventory') || scopes.includes('read_products'), 'accessScopes',
            scopes.length ? scopes.join(', ') : '(فاضية — الأداة محتاجة read_inventory و read_products)');
          // ℹ️ read_all_orders: الأداة دي مابتقراش أوردرات (inventory_levels فقط) — معلومة مش شرط (§3.2)
          add(true, 'read_all_orders', scopes.includes('read_all_orders') ? 'ممنوحة' : 'غير ممنوحة — مش مطلوبة للأداة دي (مخزون بس)');
          // v3.9.0 (worker-builder ⑨ · v4.6.0) — اسم الـ Custom App + الإصدار المطلوب ↔ الفعلي. التوكن من الكاش
          // (shopifyGQL فوق لسه جايبه). الدالة مابترميش — الفشل سطر ❌ لوحده.
          checks.push(...await diagShopifyApp(env, await getAccessToken(env), API_VERSION));
          if (_lastThrottle) add(true, 'throttleStatus',
            `متاح ${_lastThrottle.currentlyAvailable} من ${_lastThrottle.maximumAvailable} · استرجاع ${_lastThrottle.restoreRate}/ث`);
          if (_lastQueryCost) add(true, 'actualQueryCost',
            `آخر نداء كلّف ${_lastQueryCost.actual ?? '؟'} نقطة (المطلوب ${_lastQueryCost.requested ?? '؟'})`);
        } catch (e) { add(false, 'Shopify', `فشل: ${e.message}`); }

        // طابور إعادة الويبهوك (v3.3.0) — بيتعمل تلقائيًا؛ الرقم هنا = أحداث مستنية الـ Cron
        try {
          await ensureRetryTable(env.DB);
          const r = await env.DB.prepare('SELECT COUNT(*) AS n, MIN(first_queued_at) AS oldest FROM wp_stock_sync_retry').first();
          add(true, 'D1 retry queue', r?.n
            ? `${r.n} حدث مستني الإعادة (أقدمهم من ${r.oldest}) — الـ Cron بيفرّغهم كل ١٥ دقيقة`
            : 'فاضي — مفيش أحداث متأجّلة');
        } catch (e) { add(false, 'D1 retry queue', `فشل: ${e.message} — الويبهوك المرفوض بـ 429 هيضيع`); }

        // endpoint الدفعات (v3.2.0 — والويبهوك بيعتمد عليه من v3.3.0) — POST بـ items:[] **بدون أي كتابة**.
        // 400 = الـ route شغّال والسر مقبول · 404 = السنيپت لسه ما اتلصقش · 401/403 = السر غلط · 429 = سقف الاستضافة
        try {
          const res = await fetch(`${String(env.WP_BASE_URL || '').replace(/\/$/, '')}/wp-json/ecommoda/v1/variation-stocks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-EcomModa-Secret': env.WP_SYNC_SECRET || '' },
            body: JSON.stringify({ items: [] }),
          });
          if (res.status === 400) add(true, 'WooCommerce batch endpoint', '400 على items فاضية = route الدفعات شغّال والسر مقبول');
          else if (res.status === 404) add(false, 'WooCommerce batch endpoint', '404 — سنيپت الدفعات (variation-stocks) لسه ما اتلصقش على WordPress — الويبهوك والمزامنة الشاملة الاتنين مش هيشتغلوا');
          else if (res.status === 401 || res.status === 403) add(false, 'WooCommerce batch endpoint', `${res.status} — WP_SYNC_SECRET مرفوض من WordPress`);
          else if (res.status === 429) add(false, 'WooCommerce batch endpoint', '429 — سقف الاستضافة (استنى ~دقيقتين وأعد الفحص)');
          else add(false, 'WooCommerce batch endpoint', `HTTP ${res.status} (المتوقع 400 على items فاضية)`);
        } catch (e) { add(false, 'WooCommerce batch endpoint', `تعذّر الوصول: ${e.message}`); }

        // endpoint المسودة (v3.7.0) — نفس الفكرة: items:[] بدون أي كتابة. 404 = السنيپت لسه ما اتلصقش (المخزون بيشتغل عادي
        // بس مفيش مسودة: المحاولة بتتسجّل unexpected_error/الطابور). الفحص مش بيتعمل لو الميزة مقفولة (DRAFT_ON_ZERO_STOCK=off).
        const draftOn = String(env.DRAFT_ON_ZERO_STOCK ?? 'on').toLowerCase() !== 'off';
        if (!draftOn) {
          add(true, 'WooCommerce product-status endpoint', 'الميزة مقفولة (DRAFT_ON_ZERO_STOCK=off) — مفيش مسودات');
        } else {
          try {
            const res = await fetch(`${String(env.WP_BASE_URL || '').replace(/\/$/, '')}/wp-json/ecommoda/v1/${WP_PRODUCT_STATUS_ROUTE}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-EcomModa-Secret': env.WP_SYNC_SECRET || '' },
              body: JSON.stringify({ items: [] }),
            });
            if (res.status === 400) add(true, 'WooCommerce product-status endpoint', '400 على items فاضية = route المسودة شغّال والسر مقبول');
            else if (res.status === 404) add(false, 'WooCommerce product-status endpoint', '404 — سنيپت المسودة (product-status) لسه ما اتلصقش على WordPress — المخزون شغّال بس مفيش تحويل لمسودة');
            else if (res.status === 401 || res.status === 403) add(false, 'WooCommerce product-status endpoint', `${res.status} — WP_SYNC_SECRET مرفوض من WordPress`);
            else if (res.status === 429) add(false, 'WooCommerce product-status endpoint', '429 — سقف الاستضافة (استنى ~دقيقتين وأعد الفحص)');
            else add(false, 'WooCommerce product-status endpoint', `HTTP ${res.status} (المتوقع 400 على items فاضية)`);
          } catch (e) { add(false, 'WooCommerce product-status endpoint', `تعذّر الوصول: ${e.message}`); }
        }

        // 🔴 products/update بيبعت inventory_quantity = إجمالي كل المواقع (مفيش location_id). المتجر عنده موقع واحد (قرار 07-12-2026)
        // — لو اتفتح موقع تاني الإجمالي هيتبعت لووردبريس مجموع المواقع كلها، فلازم نعرف.
        try {
          const data = await shopifyGQL(env, '{ locations(first: 20, includeInactive: false) { nodes { id name isActive fulfillsOnlineOrders } } }');
          const locs = (data?.locations?.nodes || []).filter((l) => l.isActive);
          if (locs.length <= 1) add(true, 'Shopify Locations', `موقع واحد نشط (${locs[0]?.name || '—'}) — inventory_quantity = مخزون الموقع الوحيد`);
          else add(false, 'Shopify Locations', `${locs.length} مواقع نشطة (${locs.map((l) => l.name).join(' · ')}) — webhook products/update بيبعت إجمالي كل المواقع، مش الموقع ${env.LOCATION_ID} بس ⇒ الاستوك على ووردبريس هيبقى مجموعهم`);
        } catch (e) { add(true, 'Shopify Locations', `ماتفحصتش (${String(e.message).slice(0, 120)}) — تأكد يدويًا إن المتجر لسه عنده موقع واحد`); }

        return json({ ok: checks.every(c => c.ok), checks }, 200, request);
      }

      // ── §VERSION ──
      // فخ ٦ في CLAUDE.md: الواجهة سجل تاريخي، ففتحها مش إثبات إن الـ Worker
      // الجديد اتنشر فعلاً. الـ endpoint ده هو الإثبات: بيرجّع رقم إصدار
      // الكود اللي شغّال دلوقتي + هل الأسرار موجودة (بالوجود بس، من غير
      // أي قيمة) — يعني «السر ناقص» بقى مقروء من غير ما ننتظر تسليمة تفشل.
      // ─── §RETRY-QUEUE-ENDPOINT (v3.5.0) ──────────────────
      // قراءة فقط — الواجهة بتعرض الأحداث المستنية الإعادة (بطاقة في تاب المزامنة).
      if (action === 'get_retry_queue') {
        const q = await getRetryQueueStatus(env.DB, 20);
        return json({ ok: true, ...q }, 200, request);
      }

      if (action === 'get_config' || action === 'version') {
        return json({
          ok: true,
          tool: TOOL_NAME,
          version: TOOL_VERSION,
          logExportMax: LOG_EXPORT_MAX,
          apiVersion: API_VERSION,
          bulk: { pageSize: BULK_SYNC_PAGE_SIZE, wpBatchSize: WP_BATCH_SIZE },
          retryQueue: { cron: '15min', batch: RETRY_QUEUE_BATCH, maxAttempts: RETRY_MAX_ATTEMPTS, maxAgeHours: RETRY_MAX_AGE_MS / 3600000 },
          webhookPath: '/webhook',
          webhookTopic: 'products/update',
          draftOnZeroStock: String(env.DRAFT_ON_ZERO_STOCK ?? 'on').toLowerCase() !== 'off',
          republishOnRestock: String(env.REPUBLISH_ON_RESTOCK ?? 'on').toLowerCase() !== 'off',
          env: {
            LOCATION_ID: env.LOCATION_ID || null,
            SHOP_DOMAIN: env.SHOP_DOMAIN || null,
            WP_BASE_URL: env.WP_BASE_URL || null,
            secretsPresent: {
              CLIENT_ID: !!env.CLIENT_ID,
              CLIENT_SECRET: !!env.CLIENT_SECRET,
              WP_SYNC_SECRET: !!env.WP_SYNC_SECRET,
            },
          },
        }, 200, request);
      }

      if (action === 'get_employees') {
        const { results } = await env.DB.prepare(
          'SELECT username, display_name FROM employees WHERE is_active = 1 ORDER BY display_name'
        ).all();
        return json({ ok: true, employees: results }, 200, request);
      }
      // ──────────────────────────────────────────────────────

      // ─── §LOG-ENDPOINTS ───────────────────────────────────
      if (action === 'get_logs') {
        const entries = await getLogs(env.DB, {
          ...logParamsFrom(url, TOOL_NAME),
          // 🔴 parseInt('abc') → NaN بيوصل لـ D1 كـ bind ويرجّع خطأ غامض — الحراسة إلزامية
          // v3.9.0 — + clamp (shared-functions.md): limit سالب كان بيوصل SQL كـ `LIMIT -5` = من غير سقف.
          limit:  Number.isFinite(parseInt(url.searchParams.get('limit'), 10))
            ? Math.min(Math.max(parseInt(url.searchParams.get('limit'), 10), 1), 100) : 100,
          offset: Number.isFinite(parseInt(url.searchParams.get('offset'), 10))
            ? Math.max(parseInt(url.searchParams.get('offset'), 10), 0) : 0,
          sortBy:  url.searchParams.get('sortBy'),
          sortDir: url.searchParams.get('sortDir'),
        });
        return json({ ok: true, entries }, 200, request);
      }

      if (action === 'get_logs_count') {
        const total = await getLogsCount(env.DB, logParamsFrom(url, TOOL_NAME));
        return json({ ok: true, total }, 200, request);
      }

      if (action === 'get_logs_export') {
        // العدّ الحقيقي جنب الصفوف — عشان الواجهة تقدر تقول «٢٠٠٠ من أصل ٣٥٠٠»
        // بدل ما تقول «تم تصدير ٢٠٠٠ ✓» على ملف مقصوص.
        const params = logParamsFrom(url, TOOL_NAME);
        const [entries, total] = await Promise.all([
          getLogsExport(env.DB, params),
          getLogsCount(env.DB, params),
        ]);
        return json({
          ok: true, entries,
          cap: LOG_EXPORT_MAX,
          total,
          truncated: total > LOG_EXPORT_MAX,
        }, 200, request);
      }

      // 🔴 مسح السجل — POST بس، mode='ids' بس. الـ Worker بيحمي: tool مقفول من الكود ·
      //    login/logout مستثنيين · الموظف لازم يكون نشط · سقف LOG_DELETE_ID_MAX.
      if (action === 'delete_logs') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        const body = await request.json().catch(() => ({}));
        const employee = String(body.employee || '').trim();
        if (!employee) return json({ ok: false, error: 'employee مطلوب' }, 400, request);
        const emp = await env.DB.prepare('SELECT 1 AS ok FROM employees WHERE username = ? AND is_active = 1')
          .bind(employee).first();
        if (!emp) return json({ ok: false, error: 'الموظف غير موجود أو موقوف' }, 403, request);
        if (body.mode !== 'ids') return json({ ok: false, error: "mode لازم يكون 'ids'" }, 400, request);

        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number))]
          .filter(n => Number.isInteger(n) && n > 0);
        if (!ids.length) return json({ ok: false, error: 'ids فاضية' }, 400, request);
        if (ids.length > LOG_DELETE_ID_MAX)
          return json({ ok: false, error: `عدد كبير: ${ids.length} — الحد ${LOG_DELETE_ID_MAX}` }, 400, request);
        const deleted = await deleteLogsByIds(env.DB, TOOL_NAME, ids);

        let logged = true, logError = null;
        try {
          await writeLog(env.DB, {
            tool: TOOL_NAME, type: 'logs_deleted', employee,
            delta: -deleted,
            notes: `مسح ${deleted} صف من سجل العمليات`,
            extra: { result: 'success', stage: 'write', deleted, mode: 'ids', requested: ids.length },
          });
        } catch (e) { logged = false; logError = e.message; }
        return json({ ok: true, deleted, remaining: 0, logged, ...(logError ? { logError } : {}) }, 200, request);
      }

      // ─── §STATS ───────────────────────────────────────────
      // الأداة مالهاش شاشة تشغيل، فـ«شغّالة» و«واقفة» شكلهم واحد. الـ endpoint
      // ده بيفصل السؤالين اللي كانوا بيتخلطوا:
      //   lastEventAt  — آخر تسليمة ويبهوك وصلت (أي نوع) ⇒ الاستقبال حيّ؟
      //   lastSyncedAt — آخر مزامنة تمّت فعلًا          ⇒ الكتابة شغّالة؟
      // الاتنين اتفرقوا فعليًا يوم 09-09-2026: التسليمات فضلت واصلة والمزامنة
      // وقفت، وفضل الفرق مخفي يوم كامل لأن مفيش حاجة على الشاشة بتقيسه.
      if (action === 'get_stats') {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const [lastSynced, lastEvent, breakdown] = await Promise.all([
          env.DB.prepare(
            "SELECT MAX(timestamp) AS ts FROM logs WHERE tool = ? AND type = 'synced'"
          ).bind(TOOL_NAME).first(),
          env.DB.prepare(
            "SELECT MAX(timestamp) AS ts FROM logs WHERE tool = ? AND type NOT IN ('login','logout')"
          ).bind(TOOL_NAME).first(),
          env.DB.prepare(
            `SELECT type, COUNT(*) AS n FROM logs
             WHERE tool = ? AND type NOT IN ('login','logout') AND timestamp >= ?
             GROUP BY type`
          ).bind(TOOL_NAME, since).all(),
        ]);

        const rows = breakdown.results || [];
        // «فشل» = اللي وقف عملية مزامنة كانت مفروض تتم. الأنواع المحايدة
        // (not_linked_yet · stale_event_skipped · no_triggered_at_header ·
        // location_skipped) **مش** فشل — عدّها فشل بيخلي أكتر رقم على الشاشة
        // أقله إفادة، والموظف بيتعلّم يتجاهل الأحمر كله.
        const FAILURE_TYPES = new Set([
          'sku_mismatch', 'gtin_mismatch', 'wp_variation_not_found', 'variant_not_found',
          'wp_update_failed', 'empty_payload_bug', 'hmac_failed', 'unexpected_error',
        ]);
        let total = 0, synced = 0, failed = 0;
        const byType = {};
        for (const r of rows) {
          const n = r.n || 0;
          byType[r.type] = n;
          total += n;
          if (r.type === 'synced') synced += n;
          else if (FAILURE_TYPES.has(r.type)) failed += n;
        }

        return json({
          ok: true,
          lastSyncedAt: lastSynced?.ts || null,
          lastEventAt:  lastEvent?.ts  || null,
          last24h: { total, synced, failed, byType },
        }, 200, request);
      }
      // ──────────────────────────────────────────────────────

      return json({ ok: false, error: 'action غير معروف' }, 400, request);

    } catch (e) {
      return json({ ok: false, error: e.message || String(e) }, 500, request);
    }
  },

  // ── §CRON — تفريغ طابور الإعادة (كل ١٥ دقيقة — wrangler.toml [triggers]) ──
  // الطابور فاضي = SELECT واحد وخروج. اللي فيه بيتبعت بنداء دفعات واحد (≤ RETRY_QUEUE_BATCH).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      drainRetryQueue(env).catch((e) => safeWriteLog(env.DB, {
        tool: TOOL_NAME,
        type: 'unexpected_error',
        notes: `تفريغ طابور الإعادة فشل: ${e.message || String(e)}`,
        extra: { result: 'error', stage: 'write', origin: 'retry_queue' },
      }))
    );
  },
};

// ══════════════════════════════════════════════════════
// §WEBHOOK — handleShopifyWebhook فقط بيتحقق من التوقيع ويرد فوراً.
// كل الشغل الفعلي (WooCommerce calls) بيحصل في processProductWebhook
// جوه ctx.waitUntil — عشان منتخطاش الـ 5 ثواني اللي Shopify بتدّيها.
// تجاوزها = retry = تشغيل نفس الحدث مرتين (راجع webhook-receivers.md §6).
// ══════════════════════════════════════════════════════
async function handleShopifyWebhook(request, env, ctx) {
  const rawBody = await request.text();
  const hmacHeader = request.headers.get('X-Shopify-Hmac-Sha256');
  const webhookId = request.headers.get('X-Shopify-Webhook-Id');
  // X-Shopify-Event-Id ثابت عبر كل إعادات تسليم نفس الحدث — هو المفتاح
  // الوحيد اللي بيربط تسليمتين لنفس الحدث في السجل، لأن webhookId بيتغيّر.
  const eventId = request.headers.get('X-Shopify-Event-Id') || webhookId;
  const topic = request.headers.get('X-Shopify-Topic');
  const triggeredAt = normalizeTriggeredAt(request.headers.get('X-Shopify-Triggered-At'));

  // ── §WEBHOOK::verify ──
  // 🔴 السر بيختلف حسب إزاي الاشتراك اتعمل: اشتراك الداشبورد بيتوقّع بـ
  // store-level secret، والاشتراك المعمول بالـ API (Webhook Control Center)
  // بيتوقّع بـ CLIENT_SECRET. verifyShopifyHmacAny بتجرّب الاتنين وبترجّع
  // اسم اللي طابق عشان يتسجّل — ده الدليل على انتهاء النقل.
  const { valid, signedWith } = await verifyShopifyHmacAny(env, rawBody, hmacHeader);
  if (!valid) {
    // توقيع غلط = مش من Shopify فعلاً. نرفض بـ 401 (ده الرفض الوحيد
    // المسموح بيه — أي حاجة عدّت التوقيع بترجع 200 حتى لو فشلت، عشان
    // شوبيفاي بتحذف الاشتراك بصمت بعد ردود متكررة مش-2xx).
    // نسجّل الفشل قبل الرد — من غير اللوج ده مفيش فرق بين "سر غلط"
    // و"الويبهوك مش مسجّل" و"حد بيحاول يزوّر طلب" — الثلاثة شكلهم
    // واحد من برّه (مفيش حاجة بتحصل).
    // envKeys مقصودة: اسم السر بيفشل بنفس صمت القيمة — مسافة زايدة في
    // اسم الـ binding بتخلي env.CLIENT_SECRET undefined والداشبورد
    // بيقص الاسم في العرض فما تشوفهاش.
    ctx.waitUntil(writeLog(env.DB, {
      tool: TOOL_NAME,
      type: 'hmac_failed',
      notes: 'فشل التحقق من HMAC — CLIENT_SECRET ما طابقش — تأكد إن الاشتراك معمول من Webhook Control Center',
      extra: {
        result: 'error', stage: 'lookup', webhookId, eventId, topic, triggeredAt,
        hmacHeaderPresent: !!hmacHeader,
        bodyBytes: rawBody.length,
        secretsTried: WEBHOOK_SECRET_VARS.filter((n) => !!env[n]),
        envKeys: Object.keys(env),
      },
    }).catch(() => {}));
    return new Response('Invalid signature', { status: 401 });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    payload = {};
  }

  // ── §WEBHOOK::respondThenProcess ──
  // الرد بيتبعت فوراً بعد التحقق — الشغل الحقيقي في الخلفية، عشان
  // منتخطاش الـ 5 ثواني اللي Shopify بتدّيها.
  ctx.waitUntil(
    processProductWebhook(env, payload, { webhookId, eventId, topic, triggeredAt, signedWith }).catch((e) =>
      writeLog(env.DB, {
        tool: TOOL_NAME,
        type: 'unexpected_error',
        notes: e.message || String(e),
        extra: { result: 'error', stage: 'lookup', webhookId, eventId, topic, triggeredAt, signedWith },
      }).catch(() => {})
    )
  );

  return new Response('OK (accepted)', { status: 200 });
}

// ── §WEBHOOK::processProductWebhook (v3.7.0 — `products/update`) ──
// كل المنطق الفعلي بعد التحقق من الـ HMAC — بيشتغل في الخلفية (ctx.waitUntil) ومبيرجعش Response.
// الـ payload فيه المنتج كله: مقاساته (sku · inventory_item_id · inventory_quantity · metafield الربط) و
// metafield `custom.wordpress_id` على مستوى المنتج — فمفيش نداء شوبيفاي خالص.
//
// ⚠️ `inventory_quantity` = available **مجموعة على كل المواقع** (مفيش location_id) — المتجر عنده موقع واحد
//    (قرار أحمد 07-12-2026: مش هيفتح موقع تاني) والـ 🩺 diag بيحذّر لو الـ Locations > ١.
// ⚠️ `products/update` بيضرب مع أي تعديل (عنوان/صورة/سعر) — الكاش (§SYNCED-CACHE) بيتخطّى المقاس اللي كميته ماتغيّرتش.
// 🔴 أي فشل في الكاش = fail-open (نزامن). حارس الترتيب (claimIfNewer) بيتحجز **حتى لو الكاش قال «ماتغيّرش»**،
//    وإلا حدث أقدم وصل متأخر ممكن يكتب قيمة قديمة.
async function processProductWebhook(env, payload, meta) {
  const { webhookId, eventId, topic, triggeredAt, signedWith } = meta;
  const startedAt = Date.now();
  const source = { webhookId, eventId, topic, signedWith };
  const productId = payloadId(payload);

  // ── §WEBHOOK::payloadGuard ──
  if (!productId || !Array.isArray(payload.variants)) {
    await writeLog(env.DB, {
      tool: TOOL_NAME, type: 'empty_payload_bug',
      notes: 'Payload وصل فاضي أو من غير variants[] — تعذّر معرفة أي مقاس اتغيّر',
      extra: { result: 'rejected', stage: 'lookup', ...source, triggeredAt },
    });
    return;
  }

  const wpProductId = toPositiveInt(payloadMetafield(payload.metafields, 'custom', 'wordpress_id'));

  // ── المقاسات: اللي مربوط ومش مربوط + إجمالي الكمية ──
  // الإجمالي = مجموع max(0, الكمية) لكل المقاسات (مربوطة أو لأ). أي كمية مش رقم ⇒ الإجمالي «غير معروف»
  // (null) ⇒ مفيش مسودة أبدًا (نفس مبدأ quantityGuard: غير معروف ≠ صفر).
  const variants = [];
  let total = 0, totalKnown = true;
  for (const v of payload.variants) {
    const qty = toQuantity(v?.inventory_quantity);
    if (qty === null) totalKnown = false; else total += Math.max(0, qty);
    variants.push({
      variantId: payloadId(v), inventoryItemId: v?.inventory_item_id != null ? String(v.inventory_item_id) : null,
      sku: v?.sku || null, qty,
      wpVarId: toPositiveInt(payloadMetafield(v?.metafields, 'custom', 'wordpress_variation_id')),
    });
  }
  const productTotal = totalKnown ? total : null;
  const productBase = { ...source, productId, wordpressProductId: wpProductId, productTotal, variantsInPayload: variants.length };
  const wlog = (entry) => safeWriteLog(env.DB, { tool: TOOL_NAME, ...entry });
  let rows = 0;   // عدد صفوف السجل اللي اتكتبت (لو صفر ⇒ صف نبض واحد مضغوط تحت)
  const row = async (entry) => { rows++; return wlog(entry); };

  const linked = variants.filter((v) => v.wpVarId && v.variantId && v.inventoryItemId);
  const unlinked = variants.filter((v) => !v.wpVarId);

  // ── غير المربوط: صف not_linked_yet بخنق ٢٤ س (نفس سلوك v3.5.0) ──
  for (const v of unlinked) {
    if (!v.inventoryItemId) continue;
    if (!(await shouldLogNotLinked(env.DB, v.inventoryItemId))) continue;
    await row({
      type: 'not_linked_yet', sku: v.sku,
      notes: 'الـ variant ده لسه من غير WordPress Variation Id metafield',
      extra: { result: 'rejected', stage: 'lookup', origin: 'webhook', ...productBase, inventoryItemId: v.inventoryItemId, variantId: v.variantId },
    });
  }

  // ── الكاش: آخر كمية زامنّاها لكل مقاس + للمنتج (product:<id>) ──
  let cache = new Map();
  try { cache = await readSyncedQuantities(env.DB, [...linked.map((v) => v.inventoryItemId), PRODUCT_KEY_PREFIX + productId]); }
  catch (e) { console.error('[cache read failed — fail-open]', e?.message || e); }
  const productCache = cache.get(PRODUCT_KEY_PREFIX + productId);

  if (!triggeredAt && linked.length) {
    await row({
      type: 'no_triggered_at_header',
      notes: 'X-Shopify-Triggered-At مش موجود — تم التنفيذ من غير ordering guard',
      extra: { stage: 'lookup', origin: 'webhook', ...productBase },
    });
  }

  // ── §WEBHOOK::orderingGuard + الكاش — لكل مقاس مربوط ──
  const pending = [];
  const claims = [];            // للتحرير لو حصل خطأ غير متوقع
  let staleCount = 0, cacheHits = 0;
  const releaseAll = async () => {
    for (const c of claims) await releaseClaim(env.DB, c.id, c.at, c.prev).catch(() => {});
  };

  try {
    for (const v of linked) {
      const base = {
        origin: 'webhook', ...productBase, inventoryItemId: v.inventoryItemId, variantId: v.variantId,
        wordpressVariationId: v.wpVarId, locationId: String(env.LOCATION_ID || ''),
      };
      // 🔴 quantityGuard: كمية مش رقم ⇒ مفيش كتابة (من غيرها {quantity:null} بيتفسّر صفر على ووردبريس)
      if (v.qty === null) {
        await row({
          type: 'empty_payload_bug', sku: v.sku,
          notes: `الكمية (inventory_quantity) وصلت غير صالحة من Shopify — اتوقف قبل الكتابة على WooCommerce`,
          extra: { result: 'rejected', stage: 'lookup', ...base },
        });
        continue;
      }
      let claimedAt = null, prevAt = null;
      if (triggeredAt) {
        const c = await claimIfNewer(env.DB, v.inventoryItemId, triggeredAt);
        if (!c.claimed) { staleCount++; continue; }
        claimedAt = triggeredAt; prevAt = c.previousTriggeredAt;
        claims.push({ id: v.inventoryItemId, at: claimedAt, prev: prevAt });
      }
      if (cache.get(v.inventoryItemId) === v.qty) { cacheHits++; continue; }   // ماتغيّرتش من آخر مزامنة

      const p = {
        variantId: v.variantId, inventoryItemId: v.inventoryItemId, sku: v.sku,
        wordpressVariationId: v.wpVarId, quantity: v.qty, base,
        syncNote: () => `تمّت مزامنة المخزون بنجاح (${Date.now() - startedAt}ms)`,
        quietUnchanged: true,          // unchanged ⇒ مفيش صف لكل مقاس (الصف المضغوط تحت)
        cacheDb: env.DB,               // نجاح الكتابة بيحدّث الكاش
        deferred: false, deferNote: null, retryAfterSec: null, deferType: null, httpStatus: null,
        claimedAt, prevAt, logged: true,
        log: async (entry) => {
          if (entry.type === 'rate_limited' || entry.type === 'wp_unavailable_queued') {
            p.deferred = true; p.deferNote = entry.notes; p.retryAfterSec = entry.extra?.retryAfterSec ?? null;
            p.deferType = entry.type; p.httpStatus = entry.extra?.httpStatus ?? null;
            return true;
          }
          rows++;
          const ok = await safeWriteLog(env.DB, { tool: TOOL_NAME, sku: v.sku, ...entry });
          if (!ok) p.logged = false;
          return ok;
        },
        release: async () => {
          if (p.deferred || !p.claimedAt) return;   // مأجَّل = الحجز يفضل (الطابور ماسكه)
          await releaseClaim(env.DB, v.inventoryItemId, p.claimedAt, p.prevAt).catch(() => {});
        },
        wasLogged: () => p.logged,
      };
      pending.push(p);
    }

    // ── §WEBHOOK::syncStock — نداء دفعات واحد لكل المقاسات اللي اتغيّرت ──
    // 🔴 429 فاضي / الموقع واقع ⇒ المقاس بيتحفظ في الطابور والحجز بيفضل. ممنوع إعادة محاولة هنا.
    let flushed = { outcomes: [], rateLimited: false };
    if (pending.length) flushed = await flushStockBatch(env, pending);
    for (const p of pending) if (p.deferred) { await queueDeferredVariant(env, p, { triggeredAt, source }); rows++; }

    // ── §DRAFT — «كل المقاسات ٠ ⇒ مسودة على ووردبريس» (v3.7.0) ──
    let draftOutcome = null;
    const draftOn = String(env.DRAFT_ON_ZERO_STOCK ?? 'on').toLowerCase() !== 'off';
    const wantsDraft = draftOn && wpProductId && productTotal === 0 && linked.length > 0 && staleCount === 0;
    // v3.8.0: رجع مخزون لمنتج كنا حوّلناه مسودة (كاش product:<id>=٠) ⇒ نشر تاني (مقفول بـ REPUBLISH_ON_RESTOCK=off)
    const republishOn = String(env.REPUBLISH_ON_RESTOCK ?? 'on').toLowerCase() !== 'off';
    const wantsPublish = republishOn && wpProductId && productTotal !== null && productTotal > 0 && productCache === 0 && linked.length > 0 && staleCount === 0;
    if (productTotal !== null && productTotal > 0 && productCache === 0 && !wantsPublish && staleCount === 0) {
      await writeSyncedQuantity(env.DB, PRODUCT_KEY_PREFIX + productId, productTotal);   // النشر مقفول ⇒ نسمح بمسودة جديدة بعدين
    }
    if (wantsPublish) {
      draftOutcome = await processProductStatus(env, {
        mode: 'publish', total: productTotal,
        productId, wpProductId, productBase, linked, triggeredAt, source, flushed,
        pendingCount: pending.length, wlog: row,
      });
    } else if (wantsDraft && productCache !== 0) {
      draftOutcome = await processProductStatus(env, {
        mode: 'draft', total: 0,
        productId, wpProductId, productBase, linked, triggeredAt, source, flushed,
        pendingCount: pending.length, wlog: row,
      });
    }

    // ── الصف المضغوط: لو الحدث ماكتبش أي صف (كل المقاسات ماتغيّرتش/مضغوطة) ⇒ صف نبض واحد ──
    // مهم لشريط الحالة («آخر تسليمة ويبهوك»): من غيره حدث تعديل عنوان ماله أثر في السجل.
    if (rows === 0) {
      const changed = pending.length;
      await wlog({
        type: staleCount && !cacheHits && !changed ? 'stale_event_skipped' : 'no_stock_change_skipped',
        sku: linked[0]?.sku ?? null, valueAfter: productTotal,
        notes: staleCount && !cacheHits && !changed
          ? 'الحدث أقدم من آخر حدث اتعالج لمقاسات المنتج ده — تم التجاهل لمنع الكتابة فوق قيمة أحدث'
          : `تحديث منتج من غير تغيير مخزون يستدعي كتابة — ${cacheHits} مقاس بنفس الكمية${changed ? ` و${changed} مقاس بنفس القيمة على الموقع` : ''}${staleCount ? ` · ${staleCount} مقاس أقدم من آخر حدث` : ''}${unlinked.length ? ` · ${unlinked.length} مقاس غير مربوط` : ''}`,
        extra: {
          result: staleCount && !cacheHits && !changed ? 'rejected' : 'already', stage: staleCount && !cacheHits && !changed ? 'lookup' : 'write',
          origin: 'webhook', ...productBase, linkedVariants: linked.length, cacheHits, staleVariants: staleCount, unlinkedVariants: unlinked.length,
          draft: draftOutcome,
        },
      });
    }
  } catch (e) {
    // أي خطأ غير متوقع — الرد لشوبيفاي اتبعت خلاص (200) قبل ما الكود ده يشتغل، فمفيش خطر إلغاء الاشتراك.
    await releaseAll();
    await writeLog(env.DB, {
      tool: TOOL_NAME, type: 'unexpected_error', notes: e.message || String(e),
      extra: { result: 'error', stage: 'lookup', ...productBase, triggeredAt, claimReleased: claims.length > 0 },
    });
  }
}

// مقاس اترفض بـ 429/52x ⇒ طابور الإعادة (نفس سلوك v3.3.0/v3.4.0 بالحرف) — الحجز بيفضل.
async function queueDeferredVariant(env, p, { triggeredAt, source }) {
  let q = null, qErr = null;
  try {
    q = await enqueueRetry(env.DB, {
      inventoryItemId: p.inventoryItemId, variationId: p.wordpressVariationId, variantId: p.variantId, sku: p.sku,
      quantity: p.quantity, triggeredAt: triggeredAt || new Date().toISOString(),
      claimed: !!p.claimedAt, lastError: p.deferNote, source,
    });
  } catch (e) { qErr = e; }

  if (q?.queued) {
    const unavail = p.deferType === 'wp_unavailable_queued';
    await safeWriteLog(env.DB, {
      tool: TOOL_NAME, type: unavail ? 'wp_unavailable_queued' : 'rate_limited', sku: p.sku, valueAfter: p.quantity,
      notes: unavail
        ? `الموقع مش متاح لحظيًا (${p.httpStatus ? 'HTTP ' + p.httpStatus : 'شبكة/timeout'}) — الحدث اتحفظ في طابور الإعادة وهيتبعت تلقائيًا في أقرب دورة (كل ١٥ دقيقة)`
        : 'WordPress رفض بسبب سقف الاستضافة (429) — الحدث اتحفظ في طابور الإعادة وهيتبعت تلقائيًا في أقرب دورة (كل ١٥ دقيقة)',
      extra: { result: 'warning', stage: 'write', ...p.base, retryAfterSec: p.retryAfterSec, httpStatus: p.httpStatus, queued: true, claimKept: !!p.claimedAt },
    });
    if (q.replaced) {
      await safeWriteLog(env.DB, {
        tool: TOOL_NAME, type: 'stale_event_skipped', sku: q.replaced.sku ?? p.sku,
        notes: 'حدث أقدم كان في طابور الإعادة لنفس الـ variant وجه حدث أحدث — اتبدّل بالأحدث',
        extra: { result: 'rejected', stage: 'lookup', ...p.base, replacedTriggeredAt: q.replaced.triggered_at },
      });
    }
  } else if (qErr) {
    // الطابور نفسه فشل — فشل واضح + إرجاع الحجز
    if (p.claimedAt) await releaseClaim(env.DB, p.inventoryItemId, p.claimedAt, p.prevAt).catch(() => {});
    await safeWriteLog(env.DB, {
      tool: TOOL_NAME, type: 'wp_update_failed', sku: p.sku, valueAfter: p.quantity,
      notes: `${p.deferNote} — وفشل حفظ الحدث في طابور الإعادة: ${qErr.message || qErr}`,
      extra: { result: 'error', stage: 'write', ...p.base, claimReleased: !!p.claimedAt },
    });
  } else {
    await safeWriteLog(env.DB, {
      tool: TOOL_NAME, type: 'stale_event_skipped', sku: p.sku,
      notes: 'فيه حدث أحدث لنفس الـ variant متخزّن في طابور الإعادة — الحدث ده أقدم، تم التجاهل',
      extra: { result: 'rejected', stage: 'lookup', ...p.base },
    });
  }
}

// ── §DRAFT::processProductStatus ── كل مقاسات المنتج ٠ على شوبيفاي ⇒ مسودة على ووردبريس (الموقع بس — شوبيفاي ماتتلمسش).
// الترتيب: المخزون الأول (نداء variation-stocks) وبعدين المسودة — والسيرفر بيتأكد بنفسه إن كل مقاسات المنتج
// على الموقع ≤ ٠ قبل ما يعمل مسودة (stock_not_zero لو لأ) فمفيش منتج فيه مخزون بيتشال من الموقع غلط.
// بيرجّع نص قصير للصف المضغوط (أو null).
// v3.8.0: نفس الدالة بتخدم الاتجاهين — mode='draft' (كل المقاسات ٠) أو 'publish' (رجع مخزون لمنتج اتحوّل مسودة بالأداة).
async function processProductStatus(env, c) {
  const { mode, total, productId, wpProductId, productBase, linked, triggeredAt, source, flushed, pendingCount, wlog } = c;
  const key = PRODUCT_KEY_PREFIX + productId;
  const variationIds = linked.map((v) => v.wpVarId);
  const base = { origin: 'webhook', ...productBase, kind: mode, variationIds };
  const what = mode === 'publish' ? 'نشر المنتج تاني' : 'مسودة المنتج';
  let claimedAt = null, prevAt = null;
  if (triggeredAt) {
    const cl = await claimIfNewer(env.DB, key, triggeredAt);
    if (!cl.claimed) return 'stale';
    claimedAt = triggeredAt; prevAt = cl.previousTriggeredAt;
  }
  const release = async () => { if (claimedAt) await releaseClaim(env.DB, key, claimedAt, prevAt).catch(() => {}); };
  const queueIt = async (why, e) => {
    const unavail = why === 'unavailable';
    let q = null;
    try {
      q = await enqueueRetry(env.DB, {
        inventoryItemId: key, variationId: wpProductId, variantId: productId, sku: null, quantity: total,
        triggeredAt: triggeredAt || new Date().toISOString(), claimed: !!claimedAt,
        lastError: e?.message || why, source: { ...source, kind: mode, productId, total, variationIds },
      });
    } catch (qe) { await release(); await wlog({ type: 'wp_update_failed', valueAfter: total, notes: `فشل حفظ (${what}) في الطابور: ${qe.message || qe}`, extra: { result: 'error', stage: 'write', ...base } }); return 'queue_failed'; }
    if (q?.queued) {
      await wlog({
        type: unavail ? 'wp_unavailable_queued' : 'rate_limited', valueAfter: total,
        notes: `${unavail ? 'الموقع مش متاح لحظيًا' : 'WordPress رفض بسبب سقف الاستضافة (429)'} — ${what} اتحفظ في طابور الإعادة`,
        extra: { result: 'warning', stage: 'write', ...base, queued: true, httpStatus: e?.httpStatus ?? null, retryAfterSec: e?.retryAfterSec ?? null },
      });
    }
    return 'queued';
  };

  // نداء المخزون لسه واقع/مرفوض في نفس الحدث ⇒ مفيش نداء تاني على موقع بيرفض — المسودة للطابور
  if (flushed.rateLimited) return queueIt(flushed.unavailable ? 'unavailable' : 'rate_limited', { message: 'الموقع رفض نداء المخزون في نفس الحدث' });

  if (pendingCount) await sleep(WP_BATCH_GAP_MS);   // نداءين متتاليين مش متوازيين
  let body;
  try {
    body = await wcSetProductStatus(env, [statusItem(mode, wpProductId, variationIds)]);
  } catch (e) {
    if (e instanceof RateLimitError) return queueIt('rate_limited', e);
    if (e instanceof WpUnavailableError) return queueIt('unavailable', e);
    await release();
    await wlog({ type: 'unexpected_error', valueAfter: total, notes: `فشل نداء ${what}: ${e.message || e}`, extra: { result: 'error', stage: 'write', ...base, claimReleased: !!claimedAt } });
    return 'error';
  }
  const item = body.results[0];
  if (!item || Number(item.product_id) !== Number(wpProductId)) {
    await release();
    await wlog({ type: 'unexpected_error', valueAfter: total, notes: 'رد product-status مش مطابق للمدخلات', extra: { result: 'error', stage: 'write', ...base, claimReleased: !!claimedAt } });
    return 'error';
  }
  const r = interpretStatusResult(mode, item, { base, total, wpProductId, sku: linked[0]?.sku ?? null });
  if (r.entry) await wlog(r.entry);
  if (r.cacheValue !== null) await writeSyncedQuantity(env.DB, key, r.cacheValue);
  if (r.failed) await release();
  return item.status;
}

// ══════════════════════════════════════════════════════
// §BULK-SYNC — المزامنة الشاملة (v3.2.0)
// ══════════════════════════════════════════════════════
// صفحة واحدة (BULK_SYNC_PAGE_SIZE variant) من كل الكتالوج، بتقرا الكمية
// `available` على LOCATION_ID **مباشرةً** من شوبيفاي (مش من payload ويبهوك)، وبتبعت
// المربوطين على WooCommerce دفعات ≤ WP_BATCH_SIZE (نداء واحد لكل دفعة).
//
// ⚠️ نفس حراس الويبهوك بالحرف: الكمية لازم تكون رقم صالح (مش null ← مش تصفير)،
//    حارس الموقع (LOCATION_ID **إلزامي** هنا — من غيره مفيش كمية نقراها)، حارس
//    الترتيب، والـ triple-check SKU+GTIN (على سيرفر ووردبريس).
//
// ⚠️ **قاعدة عدم الضياع:** لكل variant **مربوط** صف واحد بالظبط في D1. المش مربوط
//    بيتخطّى بلا صف (عشان منغرقش السجل بآلاف not_linked_yet — الويبهوك هو اللي
//    بيسجّله). والمؤجّل بسبب 429 بياخد `rate_limited` (warning) والصفحة بتتعاد.
//
// 🔴 429 بجسم فاضي = سقف الاستضافة → circuit breaker: بيوقف الدورة، بيرجّع الحجوزات،
//    ومفيش إعادة محاولة جوّه نفس الاستدعاء. `nextCursor` = **نفس cursor الصفحة**
//    والواجهة بتعيدها بعد الانتظار.
const BULK_VARIANTS_QUERY = `
  query BulkStock($cursor: String, $loc: ID!) {
    productVariants(first: ${BULK_SYNC_PAGE_SIZE}, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          id
          sku
          metafield(namespace: "custom", key: "wordpress_variation_id") { value }
          product {
            id
            tracksInventory
            totalInventory
            metafield(namespace: "custom", key: "wordpress_id") { value }
          }
          inventoryItem {
            id
            tracked
            inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { name quantity } }
          }
        }
      }
    }
  }`;

// ── §BULK-SYNC::prepareBulkVariant ── صفر نداءات WordPress هنا.
// بترجّع { done: 'rejected' } (الصف اتكتب خلاص) أو { pending } (جاهز للدفعة).
async function prepareBulkVariant(env, node, ctx) {
  const { batchTag, startedAt, employee } = ctx;
  const variantId = String(node.id || '').split('/').pop();
  const inventoryItemId = String(node.inventoryItem?.id || '').split('/').pop();
  const sku = node.sku || null;
  const wordpressVariationId = node.metafield?.value;
  let logged = true;

  const log = async (entry) => {
    const ok = await safeWriteLog(env.DB, { tool: TOOL_NAME, sku, employee, ...entry });
    if (!ok) logged = false;
    return ok;
  };
  const base = { origin: 'bulk_sync', webhookId: batchTag, eventId: batchTag, variantId, inventoryItemId, wordpressVariationId, locationId: String(env.LOCATION_ID) };

  // ── حارس الموقع + الكمية — نفس منطق quantityGuard في الويبهوك ──
  const level = node.inventoryItem?.inventoryLevel;
  if (!level) {
    await log({
      type: 'location_skipped',
      notes: `الـ variant مالوش inventoryLevel على الموقع ${env.LOCATION_ID} — مفيش كمية نزامنها`,
      extra: { result: 'rejected', stage: 'lookup', ...base },
    });
    return { done: 'rejected' };
  }
  // 🔴 التتبّع مقفول = الكمية مالهاش معنى. من غير الحارس ده كنا هنبعت 0 ونصفّر منتج شغّال.
  const available = node.inventoryItem?.tracked === false
    ? null
    : toQuantity((level.quantities || []).find(q => q.name === 'available')?.quantity);
  if (available === null) {
    await log({
      type: 'quantity_unavailable',
      notes: node.inventoryItem?.tracked === false
        ? 'تتبّع المخزون مقفول على الـ variant ده في شوبيفاي — اتوقف قبل الكتابة (مش هنصفّر الاستوك)'
        : 'الكمية (available) مش رقم صالح من شوبيفاي — اتوقف قبل الكتابة على WooCommerce',
      extra: { result: 'rejected', stage: 'lookup', ...base },
    });
    return { done: 'rejected' };
  }

  // ── حارس الترتيب — نفس claimIfNewer بتاع الويبهوك (مفتاحه inventory_item_id) ──
  // الطابع = وقت **بداية** قراءة الصفحة: ويبهوك اتولّد بعد القراءة (triggeredAt أحدث) بيكسب،
  // وويبهوك أقدم من القراءة بيتتخطّى لأن القراءة أحدث منه.
  const { claimed, previousTriggeredAt } = await claimIfNewer(env.DB, inventoryItemId, startedAt);
  if (!claimed) {
    await log({
      type: 'stale_event_skipped',
      notes: 'فيه حدث أحدث اتعالج لنفس الـ variant بعد بداية قراءة الصفحة — القراءة دي أقدم، تم التجاهل',
      extra: { result: 'rejected', stage: 'lookup', ...base, triggeredAt: startedAt },
    });
    return { done: 'rejected' };
  }
  const release = async () => {
    try { await releaseClaim(env.DB, inventoryItemId, startedAt, previousTriggeredAt); } catch { /* أسوأ حالة: الحدث يتخطّى */ }
  };

  return {
    pending: {
      variantId, inventoryItemId, sku, wordpressVariationId, quantity: available,
      base, log, release, wasLogged: () => logged,
      cacheDb: env.DB,   // §SYNCED-CACHE — نجاح الشاملة بيحدّث «آخر كمية زامنّاها» (وإلا الويبهوك بعدها يتخطّى غلط)
    },
  };
}

// ── §BULK-SYNC::flushStockBatch ──
// بيبعت الـ pending على دفعات WP_BATCH_SIZE **متتالية** (فاصل WP_BATCH_GAP_MS — متوازي
// ممنوع). بيرجّع { outcomes[] (success|warning|error|rejected|already|deferred), rateLimited, retryAfterSec }
async function flushStockBatch(env, pendingList) {
  const n = pendingList.length;
  const outcomes = new Array(n).fill(null);
  if (n === 0) return { outcomes, rateLimited: false, retryAfterSec: null };

  const failUnexpected = async (p, message) => {
    await p.log({
      type: 'unexpected_error', notes: message,
      extra: { result: 'error', stage: 'write', ...p.base },
    });
    await p.release();
    return 'error';
  };

  try { requireEnv(env, ['WP_BASE_URL', 'WP_SYNC_SECRET']); }
  catch (e) {
    for (let i = 0; i < n; i++) outcomes[i] = await failUnexpected(pendingList[i], e.message || String(e));
    return { outcomes, rateLimited: false, retryAfterSec: null };
  }

  for (let start = 0; start < n; start += WP_BATCH_SIZE) {
    const end = Math.min(start + WP_BATCH_SIZE, n);
    if (start > 0) await sleep(WP_BATCH_GAP_MS);

    const items = [];
    for (let i = start; i < end; i++) {
      const p = pendingList[i];
      items.push({
        variation_id:  Number(p.wordpressVariationId),
        expected_sku:  String(p.sku || ''),
        expected_gtin: String(p.variantId),     // GTIN على ووردبريس = Shopify variant numeric ID
        quantity:      p.quantity,
      });
    }

    let body;
    try {
      body = await wcBatchUpdateStock(env, items);
    } catch (e) {
      if (e instanceof RateLimitError) {
        for (let i = start; i < n; i++) {
          const p = pendingList[i];
          await p.log({
            type: 'rate_limited',
            notes: 'WordPress رفض بسبب سقف الاستضافة (429) — اتوقفت الدورة والحجز اترجّع',
            extra: { result: 'warning', stage: 'write', ...p.base, retryAfterSec: e.retryAfterSec },
          });
          await p.release();
          outcomes[i] = 'deferred';
        }
        return { outcomes, rateLimited: true, retryAfterSec: e.retryAfterSec };
      }
      if (e instanceof WpUnavailableError) {
        // 🔴 circuit breaker زي الـ 429: أول 52x يوقف الدورة (مفيش دفعات تانية على موقع واقع). القرار (طابور/فشل) عند المنادي.
        for (let i = start; i < n; i++) {
          const p = pendingList[i];
          await p.log({
            type: 'wp_unavailable_queued',
            notes: `الموقع مش متاح لحظيًا (${e.httpStatus ? 'HTTP ' + e.httpStatus : 'شبكة/timeout'}) — اتوقفت الدورة والحجز اترجّع ولازم الحدث يتعاد`,
            extra: { result: 'warning', stage: 'write', ...p.base, httpStatus: e.httpStatus },
          });
          await p.release();
          outcomes[i] = 'deferred';
        }
        return { outcomes, rateLimited: true, unavailable: true, retryAfterSec: null };
      }
      // أي خطأ تاني على الدفعة كلها: unexpected_error + إرجاع الحجز، وكمّل للدفعة اللي بعدها
      for (let i = start; i < end; i++) outcomes[i] = await failUnexpected(pendingList[i], `فشل نداء الدفعة: ${e.message || e}`);
      continue;
    }

    for (let i = start; i < end; i++) {
      const p = pendingList[i];
      const item = body.results[i - start];
      try {
        if (!item || Number(item.variation_id) !== Number(p.wordpressVariationId)) {
          outcomes[i] = await failUnexpected(p, 'رد الدفعة مش مطابق للمدخلات (results ناقصة أو بترتيب مختلف)');
        } else {
          outcomes[i] = await applyStockBatchResult(p, item);
        }
      } catch (e) {
        outcomes[i] = await failUnexpected(p, e.message || String(e));
      }
    }
  }
  return { outcomes, rateLimited: false, retryAfterSec: null };
}

// ── §BULK-SYNC::applyStockBatchResult ── نتيجة item واحد من السيرفر → صف D1
// بيرجّع واحدة من مفردات extra.result المقفولة (constants §12).
// ⚠️ مفتاح type بيتكتب **صريح** في كل مكان (مفيش shorthand — worker-builder Step 7)
async function applyStockBatchResult(p, item) {
  const old = toQuantity(item.old_quantity);
  switch (item.status) {
    case 'updated':
      await p.log({
        type: 'synced',
        delta: old !== null ? p.quantity - old : null,
        valueBefore: old,
        valueAfter: p.quantity,
        notes: (typeof p.syncNote === 'function' ? p.syncNote() : p.syncNote) || 'تمّت مزامنة المخزون بنجاح (مزامنة شاملة)',
        extra: { result: 'success', stage: 'write', ...p.base, wcResult: item },
      });
      if (p.cacheDb) await writeSyncedQuantity(p.cacheDb, p.inventoryItemId, p.quantity);   // §SYNCED-CACHE
      // الكتابة تمّت بس السجل فشل — الواجهة لازم تعرف الفرق
      return p.wasLogged() ? 'success' : 'warning';

    case 'unchanged':
      // 🔴 result='already' مش رفض ومش فشل: الحالة المستهدفة موجودة أصلاً.
      //    وهي **أكتر نتيجة متوقّعة** في الشاملة — لو اتحسبت فشل، أكتر رسالة تبقى أقلها إفادة.
      if (p.cacheDb) await writeSyncedQuantity(p.cacheDb, p.inventoryItemId, p.quantity);   // §SYNCED-CACHE
      if (p.quietUnchanged) return 'already';   // الويبهوك: صف واحد مضغوط للحدث كله (مش صف لكل مقاس)
      await p.log({
        type: 'no_stock_change_skipped',
        valueBefore: p.quantity,
        valueAfter: p.quantity,
        notes: 'الاستوك على WooCommerce مطابق فعلًا لشوبيفاي — السيرفر ماكتبش حاجة',
        extra: { result: 'already', stage: 'write', ...p.base },
      });
      return 'already';

    case 'sku_mismatch':
      await p.log({
        type: 'sku_mismatch',
        notes: `SKU مختلف — Shopify: "${p.sku}" | ${item.message || 'WordPress'}`,
        extra: { result: 'rejected', stage: 'lookup', ...p.base },
      });
      return 'rejected';
    case 'gtin_mismatch':
      await p.log({
        type: 'gtin_mismatch',
        notes: `GTIN لا يطابق Variant ID (متوقع: "${p.variantId}") — ${item.message || ''}`,
        extra: { result: 'rejected', stage: 'lookup', ...p.base },
      });
      return 'rejected';
    case 'not_found':
      await p.log({
        type: 'wp_variation_not_found',
        notes: `WordPress Variation Id (${p.wordpressVariationId}) مش موجود على WordPress`,
        extra: { result: 'rejected', stage: 'lookup', ...p.base },
      });
      return 'rejected';

    case 'bad_request':
    case 'save_failed':
      // 🔴 error مش rejected: النداء **وصل** لـ WooCommerce واترفض/فشل (constants §12)
      await p.log({
        type: 'wp_update_failed',
        valueAfter: p.quantity,
        notes: `فشل تحديث WordPress (${item.status}): ${item.message || ''}`,
        extra: { result: 'error', stage: 'write', ...p.base, wpStatus: item.status },
      });
      await p.release();
      return 'error';

    default:
      throw new Error(`status غير معروف من السيرفر: "${item.status}"`);
  }
}

// ── §BULK-DRAFT::collectDraftCandidate ──
// شوبيفاي بترجّع `product.totalInventory` (مجموع available لكل مقاسات المنتج — مربوطة وغير مربوطة، كل المواقع) و
// `tracksInventory` مع كل variant، فمفيش تجميع بين الصفحات ولا استعلام زيادة: المنتج اللي مقاساته على صفحتين بيظهر
// بنفس الإجمالي في الصفحتين. 🔴 `tracksInventory=false` ⇒ totalInventory=0 من غير ما يكون فيه «صفر حقيقي» ⇒ ممنوع مسودة.
// 🔴 أي مقاس في الصفحة متتبّع وكميته > ٠ أو التتبّع عليه مقفول ⇒ المنتج مش مرشّح. والسيرفر بيتأكد من مخزون كل
// مقاسات المنتج على الموقع بنفسه (stock_not_zero) — يعني مقاس على صفحة تانية لسه ماتزامنش مش بيتشال غلط.
function collectDraftCandidate(drafts, node) {
  const prod = node.product;
  const pid = String(prod?.id || '').split('/').pop();   // GraphQL gid → رقم
  if (!/^\d+$/.test(pid)) return;
  let c = drafts.get(pid);
  if (!c) {
    const wpProductId = toPositiveInt(prod.metafield?.value);
    const total = Number(prod.totalInventory);
    // v3.8.0: total ≤ ٠ ⇒ مرشّح مسودة · total > ٠ ⇒ مرشّح «نشر تاني» (بيتفلتر بكاش product:<id>=٠ في runBulkDrafts —
    // يعني بس المنتجات اللي الأداة حوّلتها مسودة قبل كده؛ الباقي بيتخطّى من غير نداء)
    const mode = Number.isFinite(total) && total > 0 ? 'publish' : 'draft';
    c = { productId: pid, wpProductId, total, mode, variationIds: [], sku: node.sku || null, blocked: false };
    if (!wpProductId || prod.tracksInventory !== true || !Number.isFinite(total)) c.blocked = true;
    drafts.set(pid, c);
  }
  const qty = toQuantity((node.inventoryItem?.inventoryLevel?.quantities || []).find((q) => q.name === 'available')?.quantity);
  if (c.mode === 'draft' && (node.inventoryItem?.tracked === false || qty === null || qty > 0)) c.blocked = true;
  const vid = toPositiveInt(node.metafield?.value);
  if (vid) c.variationIds.push(vid);
}

// ── §BULK-DRAFT::runBulkDrafts ── كاش المنتج (product:<id>=٠) بيتخطّى · حارس الترتيب بنفس طابع الصفحة ·
// نداءات product-status بدفعات ≤٢٠ متتالية · 429/52x ⇒ طابور الإعادة (نفس صف الويبهوك) بدل إعادة الصفحة.
async function runBulkDrafts(env, drafts, ctx, stats) {
  const { batchTag, startedAt, employee, afterStockCall } = ctx;
  const draftOn = String(env.DRAFT_ON_ZERO_STOCK ?? 'on').toLowerCase() !== 'off';
  const republishOn = String(env.REPUBLISH_ON_RESTOCK ?? 'on').toLowerCase() !== 'off';
  let list = [...drafts.values()].filter((c) => !c.blocked && c.variationIds.length && (c.mode === 'publish' ? republishOn : draftOn));
  stats.candidates = list.filter((c) => c.mode === 'draft').length;   // مرشّحي المسودة (النشر التاني بيتعدّ في republished)
  if (!list.length) return;
  let cache = new Map();
  try { cache = await readSyncedQuantities(env.DB, list.map((c) => PRODUCT_KEY_PREFIX + c.productId)); } catch { /* fail-open */ }
  list = list.filter((c) => {
    const cv = cache.get(PRODUCT_KEY_PREFIX + c.productId);
    if (c.mode === 'publish') return cv === 0;                       // مفيش «مسودة بالأداة» ⇒ مفيش حاجة تتنشر
    if (cv === 0) { stats.cached++; return false; }
    return true;
  });
  if (!list.length) return;

  // حارس الترتيب: ويبهوك أحدث للمنتج اتعالج بعد بداية قراءة الصفحة ⇒ القراءة دي أقدم
  const claimed = [];
  for (const c of list) {
    const key = PRODUCT_KEY_PREFIX + c.productId;
    const cl = await claimIfNewer(env.DB, key, startedAt);
    if (!cl.claimed) { stats.skipped++; continue; }
    claimed.push({ ...c, key, prev: cl.previousTriggeredAt });
  }
  const releaseOne = (c) => releaseClaim(env.DB, c.key, startedAt, c.prev).catch(() => {});
  const mkBase = (c) => ({
    origin: 'bulk_sync', webhookId: batchTag, eventId: batchTag, kind: c.mode, productId: c.productId,
    wordpressProductId: c.wpProductId, productTotal: c.total, variationIds: c.variationIds,
  });
  const wlog = (c, entry) => safeWriteLog(env.DB, { tool: TOOL_NAME, sku: c.sku, employee, ...entry });

  for (let i = 0; i < claimed.length; i += WP_PRODUCT_STATUS_BATCH) {
    const chunk = claimed.slice(i, i + WP_PRODUCT_STATUS_BATCH);
    if (i > 0 || afterStockCall) await sleep(WP_BATCH_GAP_MS);   // نداءات متتالية مش متوازية
    let body;
    try {
      body = await wcSetProductStatus(env, chunk.map((c) => statusItem(c.mode, c.wpProductId, c.variationIds)));
    } catch (e) {
      if (e instanceof RateLimitError || e instanceof WpUnavailableError) {
        // الموقع بيرفض/واقع: الباقي (الدفعة دي وما بعدها) في الطابور والـ Cron بيكمّل — الحجز بيفضل
        for (const c of claimed.slice(i)) {
          try {
            const q = await enqueueRetry(env.DB, {
              inventoryItemId: c.key, variationId: c.wpProductId, variantId: c.productId, sku: null, quantity: c.mode === 'publish' ? c.total : 0,
              triggeredAt: startedAt, claimed: true, lastError: e.message,
              source: { webhookId: batchTag, eventId: batchTag, origin: 'bulk_sync', kind: c.mode, productId: c.productId, total: c.mode === 'publish' ? c.total : 0, variationIds: c.variationIds },
            });
            if (q?.queued) {
              const unavail = e instanceof WpUnavailableError;
              await wlog(c, {
                type: unavail ? 'wp_unavailable_queued' : 'rate_limited', valueAfter: c.total,
                notes: `${unavail ? 'الموقع مش متاح لحظيًا' : 'WordPress رفض بسبب سقف الاستضافة (429)'} — ${c.mode === 'publish' ? 'نشر المنتج تاني' : 'مسودة المنتج'} اتحفظ في طابور الإعادة`,
                extra: { result: 'warning', stage: 'write', ...mkBase(c), queued: true },
              });
              stats.queued++;
            } else { stats.skipped++; }
          } catch (qe) { await releaseOne(c); stats.failed++; }
        }
        return;
      }
      for (const c of chunk) {
        await releaseOne(c);
        await wlog(c, { type: 'unexpected_error', valueAfter: c.total, notes: `فشل نداء product-status (${c.mode === 'publish' ? 'نشر' : 'مسودة'}): ${e.message || e}`, extra: { result: 'error', stage: 'write', ...mkBase(c) } });
        stats.failed++;
      }
      continue;
    }
    for (let j = 0; j < chunk.length; j++) {
      const c = chunk[j];
      const item = body.results[j];
      if (!item || Number(item.product_id) !== Number(c.wpProductId)) {
        await releaseOne(c);
        await wlog(c, { type: 'unexpected_error', valueAfter: c.total, notes: 'رد product-status مش مطابق للمدخلات', extra: { result: 'error', stage: 'write', ...mkBase(c) } });
        stats.failed++;
        continue;
      }
      try {
        const r = interpretStatusResult(c.mode, item, { base: mkBase(c), total: c.total, wpProductId: c.wpProductId, sku: c.sku });
        if (r.entry) await wlog(c, r.entry);
        if (r.cacheValue !== null) await writeSyncedQuantity(env.DB, c.key, r.cacheValue);
        if (r.failed) { await releaseOne(c); stats.failed++; }
        else if (item.status === 'drafted') stats.drafted++;
        else if (item.status === 'published') stats.republished++;
        else stats.skipped++;
        // stock_not_zero / stock_zero: مقاس لسه مستني على الموقع — بنرجّع الحجز عشان أي ويبهوك/شاملة جاية تحاول تاني
        if (r.retryable) await releaseOne(c);
      } catch (e) { await releaseOne(c); stats.failed++; }
    }
  }
}

// ── §BULK-SYNC::runBulkSyncPage ──
async function runBulkSyncPage(env, cursor, employee = null) {
  // 🔴 LOCATION_ID **إلزامي** للشاملة (Step 5A ⑧): غيابه في الويبهوك بيلغي الحارس بصمت،
  //    وهنا بيخلّي الاستعلام نفسه `Location/undefined` — فبنوقف باسم المتغيّر.
  requireEnv(env, ['SHOP_DOMAIN', 'CLIENT_ID', 'CLIENT_SECRET', 'LOCATION_ID', 'WP_BASE_URL', 'WP_SYNC_SECRET']);
  if (!env.DB) throw new Error('متغيرات ناقصة في الـ Worker: DB (D1 binding)');

  const startedAt = new Date().toISOString();   // قبل القراءة — شوف حارس الترتيب في prepareBulkVariant
  const batchTag = `bulk_sync_${startedAt}`;

  const data = await shopifyGQL(env, BULK_VARIANTS_QUERY, { cursor, loc: `gid://shopify/Location/${env.LOCATION_ID}` });
  const queryCost = _lastQueryCost ? [{ op: 'productVariantsStock', ..._lastQueryCost }] : [];   // ⑮ للقياس بس
  const throttleStatus = _lastThrottle;
  const conn = data?.productVariants;
  // الفحص التالت: شوبيفاي ردّت بـ data، بس بلا الحمولة اللي طلبناها
  if (!conn) throw new Error('productVariants: شوبيفاي ما رجّعتش productVariants — ' + JSON.stringify(data).slice(0, 200));

  let scanned = 0, linked = 0;
  // 🔴 عدّادات النتايج — من غيرها الواجهة بتعرض «✅ خلصت» حتى لو كل الصفوف فشلت.
  const results = { success: 0, warning: 0, error: 0, rejected: 0, already: 0 };
  let deferred = 0;   // اتأجّلت بسبب 429 — مش error، ومش من مفردات result

  const pending = [];
  const drafts = new Map();   // productId → مرشّح مسودة (§BULK-DRAFT)
  for (const edge of conn.edges) {
    scanned++;
    const node = edge.node;
    // مش مربوط بـ WooCommerce — تخطي صامت (من غير صف D1) عشان منغرقش السجل بآلاف not_linked_yet
    if (!node.metafield?.value) continue;
    linked++;
    collectDraftCandidate(drafts, node);
    const prep = await prepareBulkVariant(env, node, { batchTag, startedAt, employee });
    if (prep.done) results[prep.done]++;
    else pending.push(prep.pending);
  }

  const flushed = await flushStockBatch(env, pending);
  for (const o of flushed.outcomes) {
    if (o === 'deferred') deferred++;
    else if (o && results[o] !== undefined) results[o]++;
  }

  const rateLimited = flushed.rateLimited;

  // ── §BULK-DRAFT — مسودة المنتجات اللي كل مقاساتها ٠ (v3.7.0) ──
  // لو الصفحة هتتعاد (429/موقع واقع) مفيش مسودات دلوقتي — بتحصل في الإعادة. ممنوع نداء تاني على موقع بيرفض.
  const draftStats = { candidates: 0, drafted: 0, republished: 0, skipped: 0, failed: 0, queued: 0, cached: 0 };
  if (drafts.size && !rateLimited) {
    await runBulkDrafts(env, drafts, { batchTag, startedAt, employee, afterStockCall: pending.length > 0 }, draftStats);
  }

  return {
    scanned, linked, results, deferred, rateLimited, drafts: draftStats,
    retryAfterSec: rateLimited ? (flushed.retryAfterSec ?? RATE_LIMIT_DEFAULT_RETRY_SEC) : null,
    throttleStatus, queryCost,
    // لو rateLimited: نفس cursor الصفحة دي (مش اللي بعدها) والواجهة تعيدها بعد الانتظار
    hasMore: rateLimited ? true : conn.pageInfo.hasNextPage,
    nextCursor: rateLimited ? (cursor || null) : conn.pageInfo.endCursor,
    done: !rateLimited && !conn.pageInfo.hasNextPage,
  };
}
