<div dir="rtl" style="text-align: right;">

# مزامنة المخزون Shopify → WooCommerce (`Stylebox-Stock-Sync`)

![version](https://img.shields.io/badge/version-v3.9.0-blue)

**بتعمل إيه:** مستقبِل ويبهوك `products/update` من Shopify (من v3.7.0 — قبلها `inventory_levels/update`) — بيعمل
Triple-Check (SKU + GTIN + WordPress Variation Id) وبيحدّث استوك الـ variation
على `stylebox.online`. والواجهة (تابين): **«📦 مزامنة المخزون»** — شريط الحالة + **مزامنة شاملة يدوية**
(`bulk_sync_all`، **جديد v3.2.0**) — و**«📜 سجل العمليات»** (+ زرار **🚨 مسح السجلات** — v3.6.0).
**مين بيستخدمها:** مخزن · إدارة (السجل + المزامنة الشاملة)
**الإصدار:** Worker `v3.9.0` (`?action=get_config`) · الواجهة `v2.8.0` (شريحة النسخة في الهيدر)

> 🔴 **العقد اتغيّر 21-11-2026:** الواجهة كانت «قراءة فقط» ومكتوب كده في نافذة «عن الأداة». من v2.2.0
> فيها **زرار كتابة واحد** (المزامنة الشاملة) بطلب صريح من أحمد — اتوثّق هنا وفي «عن الأداة» **قبل** النشر.
> أي زرار كتابة تاني = قرار منتج جديد يتوثّق الأول.
>
> 🔴 **زرار كتابة تاني (07-12-2026، بطلب أحمر):** «🚨 مسح السجلات» في تاب السجل — بيمسح **الصفوف المحددة بس** من `logs` (مقفول لحد ما يتحدد صف). الـ Worker `delete_logs` (`mode:'ids'` بس، ≤٥٠٠): مقيّد بـ `tool` من الكود، login/logout مستثنيين، الموظف لازم نشط، وكل عملية بتكتب صف تدقيق `logs_deleted`. **مفيش «مسح كل المطابق للفلاتر»** (عكس `Stylebox-Price-Sync` اللي الـ Worker فيه بيدعمه والواجهة لأ).

> 🟢 **الاشتراك اتنقل لـ Webhook Control Center يوم 10-09-2026.** قبل كده كان
> ويبهوك متعمول من داشبورد شوبيفاي (Settings → Notifications → Webhooks).
> النتيجة العملية الوحيدة اللي بتوقف الأداة: **سر التوقيع اتغيّر** من
> `SHOPIFY_WEBHOOK_SECRET` لـ `CLIENT_SECRET`. تفاصيل كاملة → «نظام الويبهوك».

## الروابط

```
الواجهة    : https://ecommoda-dev.github.io/Stylebox-Stock-Sync/
الـ Worker : https://stylebox-stock-sync-worker.ecommoda-dev.workers.dev
الويبهوك   : POST https://stylebox-stock-sync-worker.ecommoda-dev.workers.dev/webhook
اسم الـ Worker في الداشبورد: stylebox-stock-sync-worker
```

## الاختبارات

```
node test.mjs        ← الـ Worker: مسار الويبهوك + طابور الإعادة (429 + 52x) + الشاملة
node check-html.mjs  ← الواجهة: بنية الـ CSS والربط في الـ JS
```

الاتنين بلا تنصيب ومن جذر الريبو.

الأداة دي كل أعطالها صامتة (شوبيفاي بتبعت، والـ Worker بيرد 200 قبل ما
يشتغل، والواجهة سجل تاريخي) — فمفيش طريقة تجرّب تعديل بالإيد من غير تغيير
مخزون حقيقي على المتجر. `test.mjs` بيقفل الفجوة دي: بينادي `fetch` بتاع
الـ Worker جوّه Node بـ D1 وشبكة مزيّفين، وبيتأكد من كل حارس.

**شغّلهم قبل أي push.** `test.mjs` لأي تعديل في `index.js`، و`check-html.mjs`
لأي تعديل في `index.html`. لو فشل فحص، اقرا اسمه — كل واحد بيقابل باج حصل
فعلًا مش حالة نظرية.

`check-html.mjs` بيمسك التلاتة اللي الـ grep بيعدّي عليهم وبيوصلوا الإنتاج
في صمت (الصفحة بتفتح والكونسول نضيف): كتلة `:root` بتتبلع جوّه selector غلط
بسبب تعليق متداخل · `var(` مش مقفولة بتسقط الـ `<style>` كله · دالة متنادية
ومش معرّفة. اتجرّب على ٦ أعطال مقصودة ومسك الستة.

⚠️ **مش بديل عن إثبات النقل.** الاختبارات بتقول إن **المنطق** صح، مش إن
الاشتراك شغّال ولا إن التسليمات بتوصل — ده لسه صفوف D1 بس هي اللي بتثبته
(«خط الأساس» تحت). وحدود التغطية التانية مكتوبة في أول `test.mjs`.

## الـ Endpoints

| المسار / `?action=` | بيعمل إيه | البوابة |
|---|---|---|
| `POST /webhook` | استقبال `products/update` من Shopify (v3.7.0) | **قبل** بوابة `WORKER_SECRET` — HMAC بس |
| `?action=get_config` | إصدار الكود المنشور + وجود الأسرار (بالوجود بس) + `bulk.pageSize/wpBatchSize` + `retryQueue` — الاسم القديم `version` لسه شغّال | `Bearer WORKER_SECRET` |
| `?action=bulk_sync_all` | **(v3.2.0)** صفحة واحدة (٥٠ variant) من المزامنة الشاملة — `cursor` للصفحة الجاية + `employee` للتسجيل. الرد: `ok` · `scanned` · `linked` · `results` (٥ مفردات) · `deferred` · `rateLimited` · `retryAfterSec` · `throttleStatus` · `queryCost` · `hasMore` · `nextCursor` · `done`. لو `rateLimited:true` فـ`nextCursor` = **نفس cursor الصفحة** | `Bearer WORKER_SECRET` |
| `?action=diag` | فحص ذاتي **بدون كتابة**: الأسرار (أسماء وأطوال) · `LOCATION_ID` · D1 · شوبيفاي OAuth والصلاحيات و`throttleStatus` · **endpoint الدفعات** (`POST variation-stocks` بـ`items:[]` — **400 = شغّال**، `404` = السنيپت لسه ما اتلصقش ⇒ الويبهوك والشاملة الاتنين واقفين) · **طابور الإعادة** (كام حدث مستني) · **(v3.9.0)** `تطبيق شوبيفاي (Custom App)` و`شوبيفاي API version` (المطلوب `API_VERSION` ↔ الفعلي من هيدر `X-Shopify-API-Version`). endpoint ووردبريس القديم (`variation-stock/{id}`) اتشال من الفحص — الـ Worker مابقاش بيناديه | `Bearer WORKER_SECRET` |
| `POST ?action=delete_logs` | **(v3.6.0)** مسح الصفوف المحددة: `{employee, mode:'ids', ids[]}` ← `ok` · `deleted` · `logged`. 400 لأي `mode` غير `ids` | `Bearer WORKER_SECRET` |
| `?action=get_stats` | شريط الحالة: آخر مزامنة ناجحة · آخر تسليمة ويبهوك · تجميع آخر ٢٤ ساعة | `Bearer WORKER_SECRET` |
| `check_employee` · `register_pin` · `verify_employee` · `log_logout` · `get_employees` | تسجيل الدخول الموحّد | `Bearer WORKER_SECRET` |
| `get_logs` · `get_logs_count` · `get_logs_export` | سجل العمليات + التصدير — فلاتر على السيرفر (`types` CSV · `search` · `dateFrom`/`dateTo`)، والتصدير بيرجّع `cap`/`total`/`truncated`. `get_logs`: `sortBy`/`sortDir` بقائمة بيضاء (قيمة غريبة ⇒ `timestamp DESC`) · `limit` ١–١٠٠ (افتراضي ١٠٠) · `offset` ≥ ٠ — من v3.9.0 القيم السالبة بتتقصّ بدل ما توصل SQL | `Bearer WORKER_SECRET` |

> فرع `?action=shopify_webhook` **اتشال** (10-09-2026). كان معلَّم TEMPORARY
> من قبل النقل؛ الاشتراك الوحيد اللي كان موجود على الداشبورد كان بيضرب
> `/webhook` بالفعل (اتأكدنا بالعين من شاشة الويبهوكس)، والاشتراك الجديد
> مسجّل على `/webhook` كمان — فمكانش ليه أي مصدر تسليمات.

> 🔴 **ترتيب الفروع في `fetch` مش تجميلي.** فرع الويبهوك لازم يفضل **قبل**
> حارس `WORKER_SECRET` — شوبيفاي مبتبعتش `Authorization`. أي إعادة ترتيب =
> كل تسليمة ويبهوك بترجع `401` والاستوك بيقف عن المزامنة بصمت.

## نظام الويبهوك (بعد النقل — 10-09-2026)

```
الاشتراك  : Webhook Control Center → 🪝 إدارة الويبهوكس
Topic     : PRODUCTS_UPDATE   (الـ header بييجي products/update) — من v3.7.0
URI       : https://stylebox-stock-sync-worker.ecommoda-dev.workers.dev/webhook
filter    : (فاضي)
includeFields : (فاضي)
سر التوقيع : CLIENT_SECRET
```

**ليه الـ topic فضل `INVENTORY_LEVELS_UPDATE` ومابقاش `PRODUCTS_UPDATE` زي
`stylebox_price_sync`؟** قرار مقصود، مش سهو:

- `INVENTORY_LEVELS_UPDATE` بيضرب **لحظة ما الاستوك يتغيّر فعلاً**، وبيجيب
  `location_id` و`available` لكل موقع لوحده — فحارس `LOCATION_ID` بيفضل ليه
  معنى. `PRODUCTS_UPDATE` بيجيب `inventory_quantity` **إجمالي كل المواقع**،
  يعني الحارس بيسقط بصمت أول ما يتفتح موقع تاني.
- أسوأ فشل ممكن في أداة استوك هو حدث بيضيع (أوفرسيلينج على ووردبريس).
  الاعتماد على `products/update` إنه هيضرب مع كل تغيير مخزون رهان زيادة
  مش مبرَّر هنا.

**الثمن المقبول:** `inventory_levels` payload مافيهوش metafields، يعني:
- مافيش `filter` يقدر يقفل ضوضاء `not_linked_yet` من عند شوبيفاي (زي ما
  عمل price_sync) — الفلترة بتفضل في الكود.
- الـ lookup اللحظي على شوبيفاي بيفضل ضروري لكل حدث (بس التوكن بقى مكاشد
  دلوقتي، فالنداء الزيادة اتشال).

### 🔴 السر اللي بيوقّع — أغلى سطر في الملف ده

| الاشتراك اتعمل إزاي | بيتوقّع بـ |
|---|---|
| داشبورد شوبيفاي (Settings → Notifications) — **القديم** | `SHOPIFY_WEBHOOK_SECRET` (store-level) |
| `webhookSubscriptionCreate` عبر الـ API / Webhook Control Center — **الحالي** | `CLIENT_SECRET` (سر التطبيق) |

التحقق بالسر الغلط بيرجّع **401 على كل تسليمة، بلا أي عرض تاني** — الاستوك
بيقف والواجهة شكلها طبيعي. عشان كده `verifyShopifyHmacAny` في `index.js`
بتجرّب الاتنين بالترتيب وبتسجّل اسم اللي طابق في `extra.signedWith`.

### إسقاط السر القديم (الخطوة الأخيرة — لسه ما اتعملتش)

القبول المزدوج ده **مؤقت بوعي**. الاستعلام اللي بيقول إن النقل خلص:

```sql
SELECT json_extract(extra,'$.signedWith') AS signed_with, COUNT(*) AS n, MAX(timestamp) AS last_ts FROM logs WHERE tool = 'wp_stock_sync' AND timestamp > '2026-09-10' GROUP BY signed_with;
```

لما يفضل `CLIENT_SECRET` بس لمدة يوم كامل فيه حركة استوك حقيقية:
1. احذف `'SHOPIFY_WEBHOOK_SECRET'` من `WEBHOOK_SECRET_VARS` في `index.js`.
2. احذف السر من Worker → Settings → Variables and Secrets.
3. اتأكد إن ويبهوك الداشبورد القديم اتشال من شوبيفاي (لو لسه موجود).

> ⚠️ لو `signed_with` رجّعت `null` لكل الصفوف، ده معناه إن الكود القديم لسه
> منشور — مش إن النقل فشل. اتأكد بـ `?action=version` (لازم `v2.0.0`).

## D1

```
tool  : wp_stock_sync
type  : synced · not_linked_yet · sku_mismatch · gtin_mismatch ·
        wp_variation_not_found · wp_update_failed · variant_not_found ·
        location_skipped · stale_event_skipped · no_triggered_at_header ·
        empty_payload_bug · hmac_failed · unexpected_error · login · logout ·
        rate_limited · no_stock_change_skipped · quantity_unavailable   ← (٣ جداد v3.2.0 — المزامنة الشاملة)
        logs_deleted   ← (v3.6.0 — صف تدقيق لكل عملية مسح من الواجهة)
        product_drafted · product_draft_skipped   ← (v3.7.0 — مسودة المنتج لو كل مقاساته ٠)
        product_republished · product_republish_skipped   ← (v3.8.0 — نشر المنتج تاني لما المخزون يرجع)
        wp_unavailable_queued   ← (v3.4.0 — الموقع واقع لحظيًا: 52x/5xx/شبكة ⇒ طابور)
```

> ℹ️ **كل صفوف الأداة من v3.2.0 فيها `extra.result` و`extra.stage`** (مفردات `constants` §12) — الويبهوك كمان،
> مش الشاملة بس. صفوف `no_triggered_at_header` استثناء مقصود (معلوماتي، من غير `result`). الاستعلام الصح لقياس
> الكتابة المؤكَّدة: `… AND json_extract(extra,'$.result') = 'success'` — مش `type` لوحده.
> (الصفوف **القديمة** قبل v3.2.0 مالهاش `result` — تتعرض «—» مش «✓».)
>
> 🔴 **عشرة من الخمستاشر مش مسجّلين في `ecommoda-constants` §7** (المسجّل هناك:
> `synced` · `not_linked_yet` · `sku_mismatch` · `unexpected_error` · `login`).
> مخالفة «التسجيل قبل أول `writeLog`» — وهي **موجودة من قبل النقل**، النقل بس
> اللي كشفها. القيم دي بتتكتب فعليًا في الإنتاج (مثلًا `wp_variation_not_found`
> بـ ١٨ صف يوم 09-09-2026). **يتسجّلوا في §7** — راجع «مسائل مفتوحة».

**جدول إضافي في نفس القاعدة** — غير `logs`/`employees` المشتركين:

```
wp_stock_sync_state (inventory_item_id TEXT PRIMARY KEY, last_triggered_at TEXT, updated_at TEXT)
```

الغرض: **حارس الترتيب**. شوبيفاي مش بتضمن ترتيب تسليم الويبهوكات، فالجدول ده
بيمنع حدث قديم (retry أو تسليم out-of-order) من الكتابة فوق قيمة أحدث.
المقارنة `INSERT .. ON CONFLICT .. WHERE` عملية **ذرّية واحدة** — مش قراءة ثم
كتابة، فمفيش سباق بين تسليمتين متزامنتين لنفس الـ variant.

```
wp_stock_sync_retry (inventory_item_id PK, variation_id, variant_id, sku, quantity, triggered_at, claimed, attempts, first_queued_at, last_error, source, updated_at)
```

**جدول التاني (v3.3.0): طابور إعادة الويبهوك** — بيتعمل **تلقائيًا** (`CREATE TABLE IF NOT EXISTS` مرة لكل isolate؛ الـ SQL كمان في تعليق `§RETRY-QUEUE` لو حبيت تعمله بإيدك). تفاصيله تحت.

## ♻️ طابور إعادة الويبهوك (v3.3.0 · 30-11-2026)

**المشكلة:** ووردبريس بيرجّع `429` بجسم فاضي (سقف الاستضافة ≈ ٣٠ نداء/دقيقة، مشترك مع Workers تانية) في لحظات الضغط، وشوبيفاي مابتعيدش بعد الـ 200 ⇒ الاستوك بيفضل قديم. اتقاس في D1 (22→29-11-2026): **١٩ حدث فشلوا** (٦ على الـ POST + ١٣ على الـ GET) من ~١٬٥٠٠ حدث (<١٫٥٪)، كلهم من مسار الويبهوك (`origin` فاضي) — مفيش ولا صف شاملة.

**السبب (متقاس مش مفترض):** كل حدث كان بيصرف **نداءين** (GET للـ triple-check + POST للكتابة). دقيقة فيها ١٩ حدث = ٣٨ نداء ⇒ فوق الحد (29-11 الساعة 12:48)، ودقيقة فيها ١٤ حدث = ٢٨ نداء عدّت (26-11 الساعة 13:15). وفي دقايق تانية (22-11) الحد اتكسر بنداءات أقل ⇒ فيه حركة تانية على الموقع ماعرفناش مصدرها. شاملة الأسعار **مش** السبب في الدقايق دي (صفوفها كلها `no_price_change_skipped` = فحص كاش D1 محلي بلا نداء ووردبريس).

**الحل (٤ حاجات):**
1. **نداء واحد لكل حدث:** الويبهوك بقى بيستخدم `variation-stocks` (نفس `flushStockBatch` بتاع الشاملة) بعنصر واحد — السيرفر بيعمل triple-check ويكتب. النص الأقل من الحمل. الـ endpoints القديمة اتشالت من الـ Worker.
2. **`unchanged` ⇒ `no_stock_change_skipped`** (`result=already`) بدل `synced` — السيرفر مابيكتبش لو الكمية متطابقة.
3. **429 فاضي ⇒ طابور مش ضياع:** الحدث بيتحفظ في `wp_stock_sync_retry` (صف واحد لكل `inventory_item_id` — الأحدث بيكسب)، بصف سجل `rate_limited` (`warning`، `extra.queued=true`)، **والحجز (claim) بيفضل** عشان إعادة تسليم نفس الحدث ماتتحسبش جديدة. **ممنوع retry/setTimeout جوّه `waitUntil`** (كل نداء زيادة وقت الضغط بيزوّد الـ 429 — نفس قاعدة `Stylebox-Price-Sync`). 429 بجسم JSON = خطأ عادي مش طابور.
4. **Cron كل ساعة** (`wrangler.toml` → `[triggers] crons = ["0 * * * *"]`، قرار أحمد): بيشتغل دايمًا، **بس الطابور الفاضي = `SELECT` واحد وخروج من غير نداء لووردبريس**. اللي فيه (≤٢٠) بيتبعت **بنداء دفعات واحد**. النتيجة النهائية (`synced` بـ `origin=retry_queue` · `sku_mismatch`…) بتتسجّل والصف بيتمسح. لسه 429/خطأ عابر ⇒ الصف يفضل (`attempts+1`) **من غير صف سجل جديد** (ماتغرقش السجل كل ساعة). بعد **٢٤ محاولة أو ٢٤ ساعة** ⇒ `wp_update_failed` نهائي وبيتمسح.

**حارس الترتيب شغّال في الطابور:** وقت التفريغ لو `wp_stock_sync_state` فيها طابع أحدث من طابع الصف ⇒ `stale_event_skipped` والصف بيتشال (ماتكتبش قيمة قديمة فوق أحدث).

**التبعة المقبولة:** حدث اتّرفض ممكن يستنى **لحد ساعة** قبل ما الاستوك يتصلّح (الـ Cron كل ساعة). لتقليلها غيّر الـ cron (مثلًا `*/15 * * * *`) — سطر واحد في `wrangler.toml`.

## ♻️ أعطال الموقع العابرة (v3.4.0 · 02-12-2026 — حادث 525)

**الحادث:** 01-12-2026 10:01 UTC نداء الدفعة رجّع `525` (Cloudflare: فشل SSL handshake مع الـ origin) فاتسجّل `unexpected_error` والحجز اترجّع **من غير إعادة** ⇒ Shopify=7 وWooCommerce=8 للـ variation `14125`. اتكرر قبل كده (`520` يوم 23-11 و`525` يوم 29-11 — صفوف D1 `531793` · `556620` · `565379`). **سبب الموقع نفسه (SSL/Cloudflare/Hostinger) لسه ما اتأكدش** — مش بج في الكود.

**اللي اتغيّر:** أي ردّ `502/503/504/520–526` أو فشل شبكة/timeout (`AbortSignal.timeout` ٢٥ ث) على نداء الدفعة بقى `WpUnavailableError` (مش `unexpected_error`):
- **الويبهوك:** نفس مسار الـ 429 بالظبط — الحدث في `wp_stock_sync_retry` والحجز بيفضل، وصف سجل `wp_unavailable_queued` (`warning`، `extra.queued=true`، `extra.httpStatus` — `null` للشبكة/timeout). الـ Cron كل ساعة بيعيده. حارس الترتيب شغّال (`stale_event_skipped`).
- **Circuit breaker:** أول عطل بيوقف الدورة (مفيش دفعات تانية على موقع واقع). **الشاملة:** نفس سلوك الـ 429 — الصفحة بتتعاد من نفس الـ cursor (`rateLimited:true`، `deferred`)، والواجهة بتستنى `retryAfterSec` الافتراضي.
- **Cron:** الموقع لسه واقع ⇒ الصف يفضل (`attempts+1`) من غير صف سجل جديد. السقف زي ما هو: **٢٤ محاولة أو ٢٤ ساعة** ⇒ `wp_update_failed` نهائي وبيتمسح.
- **اللي ما اتغيّرش:** `400/401/403/404/500` وردّ مش JSON وأخطاء التحقق = `unexpected_error` من غير إعادة (فشل حقيقي مش عابر). 429 فاضي = `rate_limited` زي الأول، و429 بجسم JSON = خطأ عادي.
- **الـ lookup stage** (`WP GET failed`): اتشال أصلًا في v3.3.0 (مفيش GET لووردبريس) — الحدثين 520/525 القدام كانوا على المسار القديم.

⚠️ **الـ timeout ممكن يبقى كتابة اتنفّذت فعلًا** والردّ ضاع — الإعادة آمنة لأن الـ endpoint بيضبط الكمية (idempotent) والسيرفر بيرجّع `unchanged`.

**حدود مقصودة (ماتعملتش):**
- **مصالحة دورية** Shopify↔WooCommerce (حل 3 في ملف الحادث) — قرار منتج لسه ما اتاخدش؛ الشاملة اليدوية هي شبكة الأمان.
- **٥٠٠ (500)** مش في القايمة عن قصد (الموقع بيرجّعه تحت ضغط التوازي — خطأ مش عطل بنية تحتية).
- الطابور مش مراقَب من الواجهة: 🩺 فحص النظام بيعرض عدده (`D1 retry queue`).

مراقبة الطابور:

```sql
SELECT inventory_item_id, sku, quantity, attempts, first_queued_at, last_error FROM wp_stock_sync_retry ORDER BY first_queued_at;
SELECT type, json_extract(extra,'$.origin') AS origin, COUNT(*) AS n, MAX(timestamp) AS last_ts FROM logs WHERE tool = 'wp_stock_sync' AND json_extract(extra,'$.origin') IN ('webhook','retry_queue') GROUP BY type, origin ORDER BY n DESC;
```

## 🔄 08-12-2026 — Worker v3.7.0 · الواجهة v2.6.0 (الويبهوك → `products/update` + مسودة لو كل المقاسات ٠)

> ⚠️ أي كلام تحت (في الأقسام الأقدم) عن `INVENTORY_LEVELS_UPDATE` أو `lookupVariantByInventoryItem` أو حارس `location_skipped` في الويبهوك **تاريخ** — اتشال في v3.7.0.

**القرارات (أحمد، 07/08-12-2026):** الويبهوك بقى `PRODUCTS_UPDATE` زي Price-Sync · الكمية = `variants[].inventory_quantity` = **available مجموع كل المواقع** (المتجر عنده موقع واحد وأحمد مش هيفتح تاني؛ 🩺 diag بيحذّر لو الـ Locations النشطة > ١) · مفيش تشغيل مزدوج (اشتراك جديد ⇒ حذف القديم فورًا) · الويبهوك فضل على API `2026-01` (ترقية `2026-10` للتطبيق كله مهمة منفصلة) · `extra.productTotal` في **كل** صف.

**الاشتراك الجديد (Webhook Control Center):** Topic `PRODUCTS_UPDATE` · URI نفس `/webhook` · filter `metafields.namespace:custom AND metafields.key:wordpress_id AND metafields.value:*` (بيقفل المنتجات غير المربوطة عند شوبيفاي) · includeFields فاضي · metafields: `custom.wordpress_id` (منتج) + `custom.wordpress_variation_id` (مقاس) · سر التوقيع `CLIENT_SECRET`.

**اللي اتغيّر في الـ Worker:**
- `processProductWebhook` بدل `processInventoryWebhook`: بيقرا المنتج كله من الـ payload (sku · variant id · `inventory_item_id` · الكمية · metafield الربط · `custom.wordpress_id`) — **صفر نداء شوبيفاي** (`lookupVariantByInventoryItem` اتشالت).
- **كاش «آخر كمية زامنّاها»** (`last_synced_quantity` في `wp_stock_sync_state`، بيتضاف تلقائيًا): المقاس اللي كميته ماتغيّرتش بيتخطّى من غير نداء. الكاش بيتكتب من `applyStockBatchResult` (يعني الويبهوك + الشاملة + إعادة الطابور). **حارس الترتيب بيتحجز حتى لو الكاش قال «ماتغيّرش»** وإلا حدث أقدم وصل متأخر يكتب قيمة قديمة. قراءة الكاش fail-open.
- **صف مضغوط:** تعديل منتج من غير تغيير مخزون = صف `no_stock_change_skipped` (`result=already`) واحد للحدث كله (بيفضل نبض لشريط الحالة).
- **المسودة** (`DRAFT_ON_ZERO_STOCK`، الافتراضي `on` في `wrangler.toml`): لو `productTotal === 0` (مجموع `max(0,available)` لكل المقاسات المربوطة وغير المربوطة؛ أي كمية مش رقم ⇒ مجهول ⇒ مفيش مسودة) والمنتج عليه `custom.wordpress_id` ⇒ **بعد** نداء المخزون، نداء `product-status` واحد. السيرفر بيتأكد بنفسه: المقاسات تابعة للمنتج، المنتج منشور، **كل** مقاسات المنتج على الموقع ≤ ٠ — وإلا `product_draft_skipped`. كاش المنتج بمفتاح `product:<id>` (٠ = اتعالج، مفيش نداء تاني؛ لما المخزون يرجع الكاش بيتحدّث).
- **الطابور:** 429/52x على نداء المسودة ⇒ صف `product:<id>` (kind=draft) والـ Cron بيفرّغه **بعد** مقاسات نفس الدورة؛ `stock_not_zero` في الـ Cron ⇒ الصف يفضل (مقاس لسه مستني).
- **endpoint ووردبريس جديد:** `wordpress/product-status-snippet.php` (`POST ecommoda/v1/product-status`) — لازم يتلصق **قبل** النشر. 🩺 diag بيفحصه (400 = شغّال، 404 = لسه).

⚠️ **حدود معروفة (قرار/تنبيه):**
- ✅ **اتقفل في v3.8.0:** الرجوع التلقائي للنشر موجود — شوف «النشر التاني» تحت. (كان: مفيش republish.)
- **أول لمس لمنتج كل مقاساته ٠ بيحوّله مسودة** (حتى لو كان منشور من زمان) — ده المطلوب، بس اعرف إن أول موجة تعديلات بعد النشر ممكن تسوّد منتجات قديمة صفرية.
- **الشاملة بتعمل مسودة كمان (v3.7.1)** — شوف تحت.
- ما اتفحصش: مقاسات مربوطة جوّه منتج من غير `custom.wordpress_id` على مستوى المنتج (الفلتر هيمنعها) — أحمد تنازل عن الفحص.
- فجوة بين نشر الـ Worker وتبديل الاشتراك: الأحداث اللي بتوصل بـ `inventory_levels/update` للـ Worker الجديد بترجع `empty_payload_bug` (مابتتزامنش) — شغّل شاملة يدوية بعد التبديل.

**الشاملة + المسودة (v3.7.1 · 08-12-2026):** استعلام الصفحة بقى بيجيب `product { id tracksInventory totalInventory metafield(custom.wordpress_id) }` مع كل variant — فإجمالي المنتج جاي في نفس الاستعلام (صفر استعلام زيادة، ولا تجميع بين صفحات؛ المنتج اللي مقاساته على صفحتين بيظهر بنفس الإجمالي في الاتنين). المرشّح: `tracksInventory=true` (🔴 غير كده الإجمالي ٠ من غير صفر حقيقي) و`totalInventory ≤ 0` وعليه `wordpress_id` ومفيش مقاس مربوط في الصفحة متتبّع وكميته > ٠ أو تتبّعه مقفول. بعد مزامنة مخزون الصفحة: كاش المنتج `product:<id>=٠` بيتخطّى · حجز بطابع الصفحة · نداءات `product-status` متتالية بدفعات ≤٢٠ (٢٥ منتج = ٢ نداء) · 429/52x ⇒ طابور الإعادة (الصفحة ماتتعادش) · لو نداء المخزون اترفض الصفحة بتتعاد وماتحصلش مسودات · `stock_not_zero` ⇒ `product_draft_skipped` وبيترجّع الحجز. الرد فيه `drafts: { candidates, drafted, skipped, failed, queued, cached }` والواجهة (v2.7.0) بتعرضه. `MIN_WORKER_VERSION = 3.7.1`.

**ترتيب النشر:** ١) الصق route `product-status` (`wordpress/product-status-snippet.php`) في سنيپت WPCode «EcomModa – Variation Stock Sync API» جوّه نفس `rest_api_init` — ✅ اتلصق 08-12-2026 (id 22056، `detect-snippet-errors` نضيف) ٢) نشر الـ Worker + الواجهة ٣) `get_config` = `3.7.0` و🩺 فحص النظام كله ✅ ٤) Webhook Control Center: أنشئ اشتراك `PRODUCTS_UPDATE` الجديد وجرّبه بـ «استقبال هنا» ٥) احذف اشتراك `INVENTORY_LEVELS_UPDATE` القديم ٦) شاملة يدوية.

```sql
SELECT type, json_extract(extra,'$.result') AS result, COUNT(*) AS n, MAX(timestamp) AS last_ts FROM logs WHERE tool = 'wp_stock_sync' AND json_extract(extra,'$.origin') = 'webhook' AND json_extract(extra,'$.topic') = 'products/update' GROUP BY type, result ORDER BY n DESC;
SELECT timestamp, sku, type, json_extract(extra,'$.productTotal') AS total, notes FROM logs WHERE tool = 'wp_stock_sync' AND type IN ('product_drafted','product_draft_skipped') ORDER BY id DESC LIMIT 50;
```

## 🟢 النشر التاني لما المخزون يرجع (v3.8.0 · 08-12-2026)

**القرار (أحمد):** المنتج اللي الأداة حوّلته مسودة بيرجع **Published** على ووردبريس أول ما إجمالي مخزونه يبقى > ٠.

- **الشرط في الـ Worker:** كاش المنتج `product:<id>` = ٠ (يعني الأداة عالجته مسودة/كان مش منشور) **و** الإجمالي > ٠ ⇒ بعد نداء المخزون، نداء `product-status` واحد بـ `status:'publish'` + `require_in_stock:true`. منتج مالوش كاش ٠ ⇒ **صفر نداء**.
- **السيرفر (آخر خط دفاع)، سنيپت `product-status` v1.1.0:** المنتج لازم **مسودة** (غير كده `unchanged`) + عليه علامة meta `_ec_drafted_by_stock_sync` (بتتكتب وقت المسودة من الأداة) وإلا `not_drafted_by_sync` — **مسودة يدوي ماتتنشرش أبدًا** + مقاس واحد على الأقل فيه مخزون على الموقع وإلا `stock_zero`. بعد النشر العلامة بتتشال.
- ⚠️ **المنتجات اللي اتحوّلت مسودة قبل v3.8.0 مالهاش العلامة** ⇒ مش بتتنشر تلقائي (صف `product_republish_skipped` بـ `reason=not_drafted_by_sync` مرة واحدة والكاش بيتحدّث). نشرها يدوي مرة واحدة.
- **نتايج وأنواع سجل:** `published` ⇒ `product_republished` (success) · `unchanged` ⇒ بدون صف · `not_drafted_by_sync`/`variation_mismatch`/`not_found` ⇒ `product_republish_skipped` · `stock_zero` ⇒ `product_republish_skipped` + الصف يفضل في الطابور (الموقع لسه ماتزامنش) · `save_failed`/`bad_request` ⇒ `wp_update_failed`. بعد النجاح كاش المنتج = الإجمالي (>٠) فالمسودة الجاية تتفتح من جديد.
- **الطابور:** نفس صف `product:<id>` بـ `source.kind='publish'` و`source.total`؛ الـ Cron بيفرّغه بعد المقاسات. **الشاملة:** نفس منطق الويبهوك (مرشّح نشر = إجمالي `totalInventory` > ٠ وكاش المنتج ٠)، `drafts.republished` في الرد، والواجهة بتعرضه.
- **kill switch:** `REPUBLISH_ON_RESTOCK = "off"` في `wrangler.toml` (مستقل عن `DRAFT_ON_ZERO_STOCK`). `get_config` بيرجّع `republishOnRestock`.
- **ترتيب النشر:** ١) الصق `wordpress/product-status-snippet.php` v1.1.0 مكان route `product-status` في سنيپت WPCode 22056 ٢) نشر الـ Worker + الواجهة ٣) 🩺 فحص النظام.

```sql
SELECT timestamp, sku, type, json_extract(extra,'$.origin') AS origin, json_extract(extra,'$.reason') AS reason, notes FROM logs WHERE tool = 'wp_stock_sync' AND type IN ('product_republished','product_republish_skipped') ORDER BY id DESC LIMIT 50;
```

## 📌 07-12-2026 (جلسة تانية) — Worker v3.6.0 · الواجهة v2.5.0

- **🚨 مسح السجلات** (فوق) + عمود checkbox في جدول السجل · **الاسم المعروض بقى «مزامنة المخزون»** (بدل «مزامنة الاستوك/استوك») في الواجهة والـ README وهذا الملف. ⚠️ **الـ `tool` في D1 فضل `wp_stock_sync`** (اسم الريبو والـ Worker كمان ماتغيّروش) — التغيير عرض بس.
- **نتيجة تجربة `inventory_levels/update` (Webhook Control Center):** الـ payload مافيهوش metafields، والحارس «مربوط/غير مربوط» **متنفّذ أصلًا هنا**: `lookupVariantByInventoryItem` بنداء GraphQL واحد لكل حدث (`inventoryItem.variants(first:1)` + `custom.wordpress_variation_id`)، و`value` فاضية ⇒ `not_linked_yet` وخروج قبل أي نداء ووردبريس (مع خنق ٢٤ س). أخطاء GraphQL (`errors`/HTTP) بتترمي ⇒ `unexpected_error` + رجوع الحجز = «غير معروف» مش «غير مربوط». **مفيش تعديل مطلوب في الـ Worker ولا في اشتراك الويبهوك.** كاش `inventory_item_id → مربوط/لا` **مش مطلوب** (اقتراح ماتجرّبش، وبيتعارض مع قرار «استعلام لحظي» لأن الـ metafield ممكن تتضاف بعدين).

## 📌 قرارات 07-12-2026 — Worker v3.5.0 · الواجهة v2.3.0

| القرار | التفاصيل |
|---|---|
| **Cron كل ١٥ دقيقة** | `*/15 * * * *` (كان كل ساعة). الطابور الفاضي = `SELECT` واحد بلا نداء ووردبريس. الخوف من الضغط اتحسم: الدفعة ≤٢٠ بنداء واحد، والـ Cron في Price-Sync متزحزح (`7-59/15`) عشان الاتنين ماينفّذوش في نفس الدقيقة على نافذة الـ 429 المشتركة. |
| **سقف الإعادة** | `RETRY_MAX_ATTEMPTS = 96` (= ٢٤ ساعة × ٤) أو ٢٤ ساعة ⇒ `wp_update_failed` نهائي. |
| **خنق `not_linked_yet`** | صف واحد لكل variant كل **٢٤ ساعة من آخر مرة اتسجّل فيها**. العمود `last_unlinked_logged_at` في `wp_stock_sync_state` (بيتضاف تلقائيًا بـ `ALTER TABLE` أول مرة) — مش جدول جديد ولا كاش ذاكرة. fail-open: لو الفحص فشل بيتسجّل عادي. ⚠️ التوفير المقدّر ~٢٨٪ بس (٢٤ ساعة)؛ أسبوعي كان هيوفّر ~٦٠٪. |
| **السر القديم اتشال من الكود** | `WEBHOOK_SECRET_VARS = ['CLIENT_SECRET']`. القياس قبل الشيل: ٥٬٧٣٧ تسليمة `CLIENT_SECRET` و٠ بالقديم في ٣٠ يوم. 🔴 **باقي على أحمد:** يحذف `SHOPIFY_WEBHOOK_SECRET` من Cloudflare → Settings → Variables and Secrets. |
| **الواجهة** | كارت «⏳ طابور الإعادة» (قراءة فقط) من `?action=get_retry_queue`. `MIN_WORKER_VERSION = 3.5.0`. |
| **مرفوض** | Worker بوابة موحّد لووردبريس ("ارفض ده خالص") — كل أداة بتنادي ووردبريس بنفسها. |
| **مؤجّل بقرار** | توحيد هيدر السر على `X-EcomModa-Secret` (Price بيستخدم `X-Sync-Header-Secret`) · سياسة الاستوك السالب · مصالحة دورية · البحث عن مصدر حركة الـ 429 المجهولة. |
| **تجربة موثّقة** | `inventory_levels/update` مافيهوش metafields (اتأكد عمليًا من `test_received_webhooks`). صندوق «Metafields (query مباشر)» في Webhook Control Center مضلّل ومااتصلّحش — الإصلاح والتجربة المقترحة في ملف منفصل لجلسة تانية. |

الكود الميت: كل مواضع «كل ساعة» اتحدّثت لـ «كل ١٥ دقيقة». قسم «إسقاط السر القديم» فوق **اتنفّذ في الكود** (الخطوة ١)؛ الخطوتين ٢ و٣ (الداشبورد) على أحمد.

## 🔁 المزامنة الشاملة (v3.2.0 · 21-11-2026)

**ليه اتعملت:** الويبهوك بيضيع لو اتّرفض (شوبيفاي مابتعيدش بعد الـ 200) وبيفضل الاستوك مختلف لحد ما الـ variant يتحرّك تاني.
مفيش وسيلة قبل كده تصلّح انحراف (زي موجة `wp_variation_not_found` في 09-09). نفس فكرة `stylebox_price_sync` → `bulk_sync_all`.

```
الواجهة  : نداء bulk_sync_all لكل صفحة (٥٠ variant) + cursor + استئناف تلقائي عند 429 + «كمّل من آخر نقطة»
الـ Worker: productVariants(first:50) → الـ metafield + available على LOCATION_ID → prepareBulkVariant (حراس) →
            flushStockBatch (دفعات ≤٢٠، فاصل ١٫٥ ث، متتالي) → applyStockBatchResult (صف D1 لكل variant)
ووردبريس : POST ecommoda/v1/variation-stocks — السيرفر بيعمل triple-check (SKU+GTIN) ويكتب (WC CRUD)
            ويرجّع نتيجة لكل item بنفس الترتيب: updated|unchanged|sku_mismatch|gtin_mismatch|not_found|bad_request|save_failed
```

- **ميزانية الـ 429** (`woocommerce-sync-helper` Step 3.5): كان GET+POST لكل variant (٢×N نداء). دلوقتي نداء واحد لكل ≤٢٠
  variant. الكتالوج ≈ ٥٬٨١٤ variant ← ~١١٧ صفحة؛ المربوط ~١٬٠٢٠ ← **~٥١–١١٧ نداء** (حسب توزيع المربوط على الصفحات) على
  ~٥–١٠ دقايق ← تحت ٣٠ نداء/دقيقة. أول 429 بجسم فاضي = **circuit breaker** (يوقف، يرجّع الحجوزات، صف `rate_limited` لكل variant،
  مفيش إعادة جوّه نفس الاستدعاء). النافذة **مشتركة** مع Workers الأسعار والأوردرات — ماتشغّلش شاملة الأسعار والاستوك مع بعض.
- **حراس الشاملة (نفس الويبهوك بالحرف):** الكمية لازم رقم صالح — `null`/تتبّع مقفول ⇒ `quantity_unavailable` **مش 0** · حارس الموقع
  (`LOCATION_ID` **إلزامي** للشاملة وغيابه ⇒ 500 باسمه) · حارس الترتيب (`claimIfNewer` بطابع = بداية قراءة الصفحة) · triple-check.
- **قاعدة عدم الضياع:** صف واحد بالظبط لكل variant **مربوط**. المش مربوط بيتخطّى **بدون** صف (مش بنغرق السجل — `not_linked_yet` للويبهوك).
- **مفيش كاش «آخر قيمة»** (الأسعار عندها): السيرفر بيقارن بالاستوك الحقيقي وبيرجّع `unchanged` → `no_stock_change_skipped` (`result=already`، عدّاد محايد مش فشل).
- **الاستوك السالب:** شوبيفاي `available` ممكن تنزل تحت الصفر (أوفرسيلينج). الويبهوك بيبعتها زي ما هي؛ endpoint الدفعات بيقبل **عدد صحيح سالب**
  لنفس السبب — لو عايز يتمنع، ده قرار منتج يتاخد قبل ما يتغيّر في الاتنين.

### 🔴 ترتيب النشر — اللي لازم يتعمل **بالترتيب**

1. **الصق `wordpress/variation-stocks-snippet.php` على ووردبريس الأول** (WPCode → `EcomModa – MCP Abilities`، **جوّه نفس** `rest_api_init` بتاع route
   `variation-stock/{id}`، من غير `<?php`). ✅ السنيپت بيعتمد على `$permission_check` — اتأكد (21-11-2026) من كود «Variation Stock Sync API» الحالي إنه موجود بنفس الاسم وبيفحص `X-EcomModa-Secret`.
   ولو اتلصق برّه الـ closure الـ route بيرد 401 دايمًا (fail-closed).
2. بعدين نشر الـ Worker (push على `main`) والواجهة.
3. 🩺 فحص النظام → لازم يطلع `WooCommerce batch endpoint ✅ (400)` و`LOCATION_ID` مضبوط.
4. شغّل شاملة **صفحة واحدة الأول** (إيقاف بعد أول صفحة) وراجع الصفوف في D1، وبعدين الكاملة.

```sql
SELECT type, json_extract(extra,'$.result') AS result, COUNT(*) AS n, MAX(timestamp) AS last_ts FROM logs WHERE tool = 'wp_stock_sync' AND json_extract(extra,'$.origin') = 'bulk_sync' GROUP BY type, result ORDER BY n DESC;
```

## المضبوط فعليًا في الداشبورد

```
Bindings : DB → ecommoda-dev-logs
Secrets  : WORKER_SECRET · CLIENT_ID · CLIENT_SECRET · WP_SYNC_SECRET
           (+ SHOPIFY_WEBHOOK_SECRET — قديم، للحذف بعد إثبات النقل)
Vars     : SHOP_DOMAIN · LOCATION_ID · WP_BASE_URL     ← من [vars] في wrangler.toml
Build watch paths : * (الافتراضي) — التضييق لسه ما اتعملش
```

**تصنيف الـ `env.*` (`ecommoda-tool-migration-playbook` §4-أ-٢):**

| المتغيّر | التصنيف | إزاي يتأكد |
|---|---|---|
| `WORKER_SECRET` · `CLIENT_ID` · `CLIENT_SECRET` · `WP_SYNC_SECRET` | سر | قيمته مستحيلة القراءة — من مصدر أحمد بس |
| `SHOPIFY_WEBHOOK_SECRET` | سر **قديم — انتقالي** | كان سر توقيع ويبهوك الداشبورد. يتحذف بعد إثبات النقل (فوق) |
| `SHOP_DOMAIN` · `WP_BASE_URL` | var بيرمي لو غاب | مُثبَت من D1: أي صف `synced` بيتكتب **بعد** نداء WooCommerce ⇒ الاتنين كانوا شغالين |
| `LOCATION_ID` | 🔴 **var ليه fallback** | **الداشبورد بعينك — ولا حاجة تانية** |

> 🔴 **ليه `LOCATION_ID` هو الخطر هنا:** الكود بيقول
> `if (env.LOCATION_ID && locationId !== env.LOCATION_ID)`. غيابه **مابيرميش** —
> بيلغي حارس الموقع بالكامل بصمت، فأي حدث مخزون من أي موقع بيتزامن على
> WooCommerce.
> ⚠️ **وسجل D1 مش هيكشفه:** `location_skipped` عنده **صفر صف** في تاريخ الأداة
> كله — وده متوقّع في الحالتين (المتجر عنده موقع واحد). يعني الفرق بين
> «المتغيّر مضبوط» و«المتغيّر ضايع» **غير قابل للقياس من السجل**.
>
> ✅ **بقى قابل للقياس من 10-09-2026:** `?action=version` بيرجّع القيمة
> الفعلية لـ `LOCATION_ID` من داخل الـ Worker الشغّال (مش سر، فعرضها آمن).
> `"LOCATION_ID": null` في الرد = الحارس ملغي دلوقتي. ده أسرع وأوثق من
> النظر في الداشبورد لأنه بيقرا من الـ runtime نفسه مش من الإعدادات.

## CORS

`ALLOWED_ORIGINS` صارمة — `https://ecommoda-dev.github.io` بس (بدون trailing
slash). بتحمي الـ endpoints الإدارية لو اتفتحت من متصفح. **مسار الويبهوك نفسه
مش معتمد على CORS** — بييجي من سيرفر شوبيفاي مش من متصفح.

✅ الدومين المهجور `ecommoda24.github.io` **مش موجود** في الكود ده.

## خط الأساس — قبل النقل (09-09-2026)

مقيس من D1 مباشرة قبل أي تعديل. الاستعلام (سطر واحد للّصق في D1 Console):

```sql
SELECT type, COUNT(*) AS n, MAX(timestamp) AS last_ts FROM logs WHERE tool = 'wp_stock_sync' GROUP BY type ORDER BY n DESC;
```

```
not_linked_yet         9,389   (آخر صف 09-09-2026 17:56 UTC)
synced                 3,063   (آخر صف 09-09-2026 09:08 UTC)
sku_mismatch             481
wp_variation_not_found    18   (كلهم يوم 09-09-2026)
login                     12
unexpected_error          10
────────────────────────────
location_skipped           0   ← صفر متوقّع (موقع واحد) — مش دليل على LOCATION_ID
```

**إثبات النقل:** نفس الاستعلام بعد أول build لازم يرجّع أرقام **مساوية أو أكبر**
مع أحدث `last_ts` — أي توقّف في `synced` بعد النقل = الويبهوك واقف.

### خط أساس تاني — قبل نقل الويبهوك (10-09-2026 · 08:40 UTC)

مقيس من D1 مباشرة قبل أي تعديل في هذه الجولة:

```
not_linked_yet         9,454   (آخر صف 10-09-2026 08:37 UTC ← الويبهوك حيّ)
synced                 3,063   (آخر صف 09-09-2026 09:08 UTC ← 🔴 واقف من إمبارح)
sku_mismatch             481   (آخر صف 09-09-2026 04:37 UTC)
wp_variation_not_found    30   (أول صف 09-09-2026 10:48 · آخر صف 10-09-2026 07:23)
login                     12
unexpected_error          10
location_skipped           0   ← صفر متوقّع (موقع واحد) — مش دليل على LOCATION_ID
```

🔴 **اقرا الأرقام دي مع بعض:** التسليمات لسه بتوصل (`not_linked_yet` النهارده)
لكن `synced` واقفة من 09-09 09:08، و`wp_variation_not_found` بدأت 09-09 10:48.
يعني **مافيش حاجة غلط في استقبال الويبهوك** — العطل بعد كده، في ووردبريس.
تفاصيل → «عطل مفتوح: WordPress بيرجّع 404».

**إثبات نقل الويبهوك تحديدًا** (غير الاستعلام فوق): أي صف جديد لازم يكون
`extra.signedWith = 'CLIENT_SECRET'` — الاستعلام في «نظام الويبهوك».

## الواجهة (اتبنت من أول وجديد — 10-09-2026 · تابين من 21-11-2026)

> **v2.2.0:** الشاشة بقت تابين (`.main-tabs-bar`): «📦 مزامنة المخزون» (شريط الحالة + شرح + المزامنة الشاملة) و«📜 سجل العمليات»
> (السجل بيتحمّل lazy أول مرة التاب يتفتح). نافذة تأكيد بتسمّي الأثر قبل الشاملة، قفل نقط التعديل أثناءها (`setUpdateLock`)،
> والخروج التلقائي مقفول طول ما هي شغّالة. نقطة الاستئناف في الذاكرة بس (refresh بيمسحها — مقصود).

النسخة القديمة كانت جدول HTML بسيط بلا App Shell ولا نافذة «عن الأداة» ولا
سجل تحديثات ولا رقم نسخة، وفلترتها في المتصفح. اتبنت من جديد على
`ecommoda-html-builder v7.0.0`:

```
Tier         : M (1200px) — الأداة فيها جدول سجل
شاشة الدخول  : خطوتين (اختيار الموظف ← PIN) + زرار إعدادات جوّه الكارت
الهيدر       : [الحالة] [👤] [↻ تحديث] [ℹ️ عن الأداة] [v2.0.0 📋] [⚙️ الإعدادات]
الجدول       : قسم موحّد — فلاتر (نوع العملية multi-select · فترة · بحث) + ترتيب + ترقيم
z-index      : قوايم 200 · دخول 500 · مودالات 600 · توست 9999
```

**اللي اتشال من الإعدادات:** حقل رابط الـ Worker. الرابط مش سر
(Standards #28) ومعروف وقت الكتابة، فبقى ثابت `WORKER_URL` في الكود.
الحقل الوحيد الباقي هو `WORKER SECRET`.

**مفتاح `localStorage` اتغيّر** من `stocksynclog_worker_secret` لـ
`stylebox_stock_sync_worker_secret`، وفيه نقل تلقائي مرة واحدة فمحدش محتاج
يعيد إدخال السر. القديم **مابيتمسحش** — مسحه بيكسر أي تبويب لسه فاتح النسخة القديمة.

### 🟢 شريط الحالة — الحاجة اللي كانت ناقصة فعليًا

```
آخر مزامنة ناجحة   ← الكتابة على WooCommerce شغّالة؟
آخر تسليمة ويبهوك   ← الاستقبال من شوبيفاي حيّ؟
آخر ٢٤ ساعة        ← إجمالي · نجح · فشل
```

**السؤالين دول اتفرقوا فعليًا يوم 09-09-2026** — التسليمات فضلت واصلة
والمزامنة وقفت، وفضل الفرق مخفي **يوم كامل** لأن الشاشة كانت سجل تاريخي بس
ومفيش حاجة عليها بتقيسه. لما الحالتين يتعارضوا (ويبهوك واصل + مفيش مزامنة
من أكتر من يوم) الواجهة بتطلّع تنبيه صريح بيقول إن المشكلة **بعد الاستقبال**.

> ⚠️ الشريط ده بيقلّل فخ ٦ **ومابيقفلوش**: هو بيقرا من D1، يعني بيقول
> «آخر صف اتكتب إمتى» — مش «الاشتراك على شوبيفاي لسه موجود». الإثبات ده
> لسه في Reclaim بتاع Webhook Control Center بس.

**عدّاد «فشل» مقصود إنه ضيّق:** `not_linked_yet` و`stale_event_skipped`
و`no_triggered_at_header` و`location_skipped` **مش فشل** ومابيدخلوش العدّاد.
لو دخلوا، أكتر رقم على الشاشة (٩٬٤٥٤ صف `not_linked_yet`) يبقى أقله إفادة
والموظف بيتعلّم يعدّي على الأحمر كله.

## فخاخ الأداة دي

- **فخ ٦ اتقلّ بس ما اتقفلش.** بقى فيه تلات إثباتات جزئية، وكل واحد بيثبت
  حاجة مختلفة — الخلط بينهم هو نفسه فخ:
  | الإثبات | بيقول إيه | **مش** بيقول إيه |
  |---|---|---|
  | شريحة `v2.0.0` + `get_config` | الكود الجديد اتنشر | إن الويبهوك بيوصل |
  | «آخر تسليمة ويبهوك» في الشريط | آخر صف اتكتب في D1 إمتى | إن الاشتراك على شوبيفاي لسه موجود |
  | «آخر مزامنة ناجحة» | الكتابة على WooCommerce اشتغلت | إن كل حدث بيتزامن |

  الإثبات القاطع إن الاشتراك حيّ لسه **Reconcile في Webhook Control Center** بس.
- 🔴 **الاشتراك بقى غير مرئي من داشبورد شوبيفاي.** بعد النقل، شاشة
  Settings → Notifications → Webhooks **مش بتعرض** الاشتراك ده خالص —
  الاشتراكات المعمولة بالـ API مالهاش وجود في الشاشة دي. مش معناه إنه
  اتمسح. مكان العرض الوحيد: Webhook Control Center → 🪝 إدارة الويبهوكس.
- **شوبيفاي بتحذف الاشتراك بصمت** بعد ردود متكررة مش-2xx، من غير أي إشعار.
  صمت السجل دليل ظرفي بس — الإثبات الوحيد هو زرار «🔄 Reconcile مع شوبيفاي»
  في Webhook Control Center.
- ✅ **مسار الويبهوك بقى واحد** (`/webhook`). فرع `?action=shopify_webhook`
  اتشال بعد التأكد إنه بلا مصدر تسليمات.
- ✅ **اسم الـ Worker في الواجهة اتصحّح** (`wc-stock-sync-worker` →
  `stylebox-stock-sync-worker`) في نص "عن الأداة" وplaceholder الإعدادات.
- **`no_triggered_at_header` مش خطأ** — معناها إن شوبيفاي ما بعتتش
  `X-Shopify-Triggered-At`، فحارس الترتيب اتخطى للحدث ده بوعي.

## استرجاع النسخ القديمة

> ده بديل الـ tags — دفع الـ tags ممنوع من جلسات Claude Code السحابية.

```
الواجهة الأصلية (Index.html بحرف كبير) محفوظة في commit: 61045a0
git show 61045a0:Index.html
```

مفيش ملفات نسخ مرقّمة (`2.0.html` …) في الريبو ده أصلاً.

**إثبات النقل النضيف — نقطتين في التاريخ:**

```
index.js   بايت ببايت من كلاودفلير في commit ea7a38f
           md5 = a8f002cd533ecc3c471c052150cfeac7 · 607 سطر
index.html نفس الـ blob SHA بتاع Index.html القديم في commit e6298e1
           dfd4053632c999d3af8698be8a8415af2abe89a4 — قبل سطر البصمة
```

> ⚠️ **الجملتين دول بيوصفوا نقل الأداة على Git (09-09-2026) بس.** بعد نقل
> الويبهوك (10-09-2026) الملفين **مابقوش** مطابقين للنسخة اللي في
> كلاودفلير وقتها — الكوميتات فوق هي مرجع «النسخة الأصلية» لو احتجت
> ترجعلها، مش وصف للملف الحالي.

## مواءمة 21-11-2026 — Worker v3.2.0 · الواجهة v2.2.0 (المزامنة الشاملة + تابين)

> مقارنة بـ `Stylebox-Price-Sync` v1.4.0 (النمط المرجعي) وبإصدارات المهارات الحالية. `node test.mjs` — **كل الفحوص عدّت** (قسم ١٧ جديد: ٣٠ حالة) و`check-html.mjs` و`check-log-values.mjs` exit 0.

| الحاجة | قبل | بعد |
|---|---|---|
| مزامنة يدوية | مفيش — الواجهة «قراءة فقط» | `bulk_sync_all` + تاب «مزامنة المخزون» (نفس تصميم الأسعار) |
| نداءات ووردبريس للشاملة | — | endpoint دفعات `variation-stocks` (١ لكل ≤٢٠ بدل ٢ لكل variant) + circuit breaker عند 429 (Step 3.5 قواعد ٤–٧) |
| صفوف D1 | بلا `extra.result`/`stage` | كلها فيها `result`/`stage` (+ `origin:'bulk_sync'` للشاملة) — Step 5A ④ ⑭ |
| `log-values.json` | `result:null` لكل القيم | `result`/`stage` مكتوبين + ٣ أنواع جديدة + `logAnchors:["log"]` (الأنكور المحلي في `prepareBulkVariant`) |
| `diag` | endpoint ووردبريس القديم بس | + endpoint الدفعات (400 = شغّال) |
| `get_config` | version + env | + `bulk.pageSize/wpBatchSize` |
| الواجهة | صفحة واحدة، «عرض فقط» | تابين · نافذة تأكيد بالأثر · عدّادات النتايج الخمسة · استئناف عند 429 · About/Changelog محدّثين |
| `MIN_WORKER_VERSION` | `3.1.0` | `3.2.0` (الواجهة بتعتمد على `bulk_sync_all`) |

## مواءمة 18-11-2026 — Worker v3.1.0 · الواجهة v2.1.0

> مواءمة مع المهارات الحالية. `node test.mjs` — **كل الفحوص عدّت** (اتزاد قسم ١٦ بخمس حالات جديدة).

| الحاجة | قبل | بعد |
|---|---|---|
| إصدار API | `2026-01` | **`2026-10`** (`inventoryItem.variants` اتفحصت على Shopify MCP) |
| `getAccessToken` | محاولة واحدة (مع كاش) | 3 محاولات + backoff قصير (مسار ويبهوك — ميزانية ~٥ ث) |
| `shopifyGQL` | بيرمي على الأخطاء | + إعادة محاولة قصيرة على `THROTTLED` + التقاط التكلفة |
| `getLogs` | `ORDER BY timestamp DESC` حرفي | **`orderByClause()`** بقائمة بيضاء + كاسر تعادل — الواجهة بقت بتبعت `sortBy`/`sortDir` والترتيب على السيرفر (كان بيرتّب صفحة الـ١٠٠ صف بس) |
| `diag` | **مفيش** (أداة بتكتب على ووردبريس!) | **اتضاف** + زرار 🩺 في الإعدادات |
| حارس `WORKER_SECRET` | `Bearer undefined` ممكن يعدّي | `typeof`+`trim` ⇒ 500 |
| الواجهة | خروج بـ`confirm` · مفيش خروج تلقائي | خروج تلقائي 60 د + خروج فوري |

## بصمة المهارات

| المهارة | الإصدار وقت آخر تعديل |
|---|---|
| ecommoda-worker-builder | v4.6.1 |
| ecommoda-constants | v6.0.1 |
| woocommerce-sync-helper | v2.2.0 |
| shopify-graphql-helper | v3.2.0 |
| shopify-webhook-helper | v1.0.0 |
| ecommoda-html-builder | v10.7.0 |

> `ecommoda-constants` v6.0.1: الرقم من بصمة `Stylebox-Price-Sync` (19-11-2026) — ماتقرتش المهارة نفسها في جلسة 21-11، والمفردات (§12) المستخدمة هنا هي نفس اللي في الأسعار.
> `shopify-webhook-helper` v1.0.0: ماتلمسش مسار الويبهوك في الجولة دي (غير إضافة `result`/`stage` على الصفوف) — الرقم مش متراجع.

آخر مطابقة: 08-12-2026 · `index.js` v3.8.0 · `index.html` v2.8.0
آخر مطابقة (worker-builder بس): 28-12-2026 · `index.js` v3.9.0 — باقي الصفوف ماتراجعتش في الجولة دي
آخر مطابقة (html-builder بس): 28-12-2026 · `index.html` v2.9.0 — صفر تغيير Worker · صفر `min`
محرّك الجدول: `EcoTable` v1.0.0 (28-12-2026 · `index.html` v2.9.0) — تاب السجل `logTable` وضع server بنفس باراميترات `get_logs*` (`types` · `search` · `dateFrom/dateTo` · `sortBy` = مفاتيح `LOG_SORT_COLUMNS`). التحديد للصفحة المعروضة وبيتصفّر مع أي تحميل (زي قبل)، و`delete_logs` بنفس الجسم `{employee, mode:'ids', ids}`. عرض الأعمدة القديم في الـ DOM اتشال (المحرّك بيحفظه بمفتاحه). `check-html.mjs` بقى يعرف `EcoTable` كـ global.

🔴 معلّقة:
- ✅ **سنيپت `variation-stocks` اتلصق وشغّال** (🩺 فحص النظام 30-11-2026: `WooCommerce batch endpoint ✅ — 400 على items فاضية`). ⚠️ **ومن v3.3.0 الويبهوك نفسه بيعتمد عليه** — لو اتشال من الموقع كل حدث بيفشل `unexpected_error` (برسالة بتسمّي الـ endpoint).
- 🔴 **اختبار حي بعد نشر v3.3.0:** ١) `?action=get_config` ⇒ `3.3.0` و`retryQueue.cron='hourly'` ٢) 🩺 فحص النظام ⇒ `D1 retry queue ✅` (الجدول بيتعمل أول مرة) ٣) غيّر مخزون variant مربوط ⇒ صف `synced` أو `no_stock_change_skipped` بـ `extra.origin='webhook'` **ونداء ووردبريس واحد** ٤) تأكد في Cloudflare → Settings → Triggers إن الـ Cron `0 * * * *` ظاهر ٥) بعد أول 429 حقيقي: صف `rate_limited` (`queued`) ثم `synced` بـ `origin=retry_queue` في الساعة الجاية.
- 🟡 **حركة تانية على نافذة الـ 429 مصدرها مجهول** (22-11 الساعة 07:42 و11:38: نداءات الاستوك لوحدها ~١٨–٢٦ ومع ذلك فشلوا). الطابور بيعالج الأثر مش السبب. لو لسه بيتكرر: افحص Workers الأوردرات/Bosta وزيارات الموقع نفسه.
- ⚠️ **تكلفة استعلام الشاملة على شوبيفاي مقدّرة مش مقيسة** (~٥ نقط/variant ⇒ ~٢٥٠ للصفحة، أقل من ٧٠٠). أول تشغيل بيرجّع `queryCost` و`throttleStatus` في الرد — لو `actualQueryCost` طلع أعلى بكتير، `BULK_SYNC_PAGE_SIZE = floor(700 ÷ التكلفة للـ variant)` (والاستعلام نفسه اتجرّب على Shopify MCP/`2026-10` وصالح).
- ⚠️ **اختبار حي بعد النشر (v3.2.0):** 🩺 فحص النظام ← `WooCommerce batch endpoint ✅` ← شاملة صفحة واحدة ← صف `synced` + مطابقة الكمية على الموقع ← الكاملة. وارجع للاستعلام فوق. ماتشغّلش شاملة الأسعار والاستوك في نفس الوقت (نافذة 429 مشتركة).
- 🟡 **الاستوك السالب** يتبعت زي ما هو (ويبهوك وشاملة) — لو عايزه يتقفل عند صفر، قرار منتج.
- ✅ **اتقفل 28-12-2026:** شاشة السجل على `EcoTable` (بلوكي `ECO-TABLE:css/js` في `index.html` — ⛔ ممنوع تعديلهم هنا، التحديث بـ `sync.mjs` من المهارة). قبل/بعد اتقارن على Worker وهمي (jsdom — مفيش Chromium في الجلسة)، والقديم تحت تاريخ.
- ✅ **اتقفل 07-12-2026:** شاشة السجل بالمعيار الجديد (فلاتر رأس العمود + قايمة `position:fixed` + chips + رؤوس ثابتة + سحب العرض) — الواجهة v2.4.0. اتجرّبت بـ Playwright (فتح/اختيار متعدد/Enter/Esc/سحب/ترتيب/مسح). ⚠️ لسه: فلتر الأرقام/الوقت وتوكنز البحث (§4–§5) مش مطبّقة — البحث نص واحد زي الـ Worker.
- 🟡 **Build watch paths** (chip لـ`index.js` وchip منفصل لـ`wrangler.toml`) — إعداد في داشبورد Cloudflare مش في الريبو، ماتأكدش منه من الجلسة دي.
- ✅ **اتقفل 18-11-2026:** «عشر قيم `type` غير مسجّلة في `ecommoda-constants` §7» — البند ده كان قبل `constants` v3.0.0؛ السجل بقى `log-values.json` جنب الكود و`node check-log-values.mjs` بيرجّع exit 0 على كل القيم.
- ⚠️ **اختبار حي لازم بعد النشر:** 🩺 فحص النظام (جديد) · وبعدها غيّر مخزون variant مربوط وتأكد من صف `synced`. وتذكّر إن `MIN_WORKER_VERSION` بقت `3.1.0` — الواجهة هتعرض ⚠️ لو الـ Worker المنشور أقدم.
- ⚠️ **اختبار حي بعد نشر v3.7.0:** `get_config` = `3.7.0` (`webhookTopic: products/update`) · 🩺 فحص النظام ✅ (بما فيه `product-status endpoint` و`Shopify Locations`) · غيّر مخزون مقاس مربوط ⇒ صف `synced` بـ `extra.topic=products/update` و`productTotal` · عدّل عنوان منتج ⇒ صف `no_stock_change_skipped` من غير نداء ووردبريس · صفّر **كل** مقاسات منتج تجريبي ⇒ `product_drafted` والمنتج مسودة على الموقع.
- ⚠️ **اختبار حي بعد نشر v3.6.0:** `get_config` = `3.6.0` · افتح السجل، حدّد صف واحد وامسحه ⇒ صف `logs_deleted` ظهر · تأكد إن الزرار مقفول من غير تحديد.

## عطل مفتوح: WordPress بيرجّع 404 (من 09-09-2026)

**مش من الأداة دي ولا من النقل** — متسجّل هنا لأنه بيخفي نجاح النقل.

> ℹ️ **تحديث v3.3.0:** `wcGetVariationStock` اتشالت (الويبهوك بقى على `variation-stocks`: `not_found` من السيرفر ⇒ `wp_variation_not_found`، و404 `rest_no_route` ⇒ `unexpected_error` باسم الـ endpoint). الفقرة دي تاريخ العطل.

`wcGetVariationStock` بترجّع `null` على 404، فبيتسجّل `wp_variation_not_found`
وبنوقف قبل أي كتابة. الأرقام:

- `wp_stock_sync` : ٣٠ صف · أول واحد **09-09-2026 10:48 UTC**
- `stylebox_price_sync` : ٥٦ صف · أول واحد **09-09-2026 10:47 UTC**

الاتنين بدأوا في نفس الدقيقة تقريبًا، وكل واحد فيهم بينادي **endpoint مختلف
بهيدر سر مختلف** (`variation-stock` بـ `X-EcomModa-Secret` مقابل
`variation-price` بـ `X-Sync-Header-Secret`). توافق زي ده معناه سبب مشترك عند
ووردبريس — مش باج في أي worker من الاتنين.

عيّنة من الـ IDs اللي رجعت 404: `1127` · `1128` · `1129` · `1183` · `1184` ·
`5021` · `17457`.

**احتمالين، ولسه ما اتحسمش أيهم** (الجلسة اللي كتبت الملف ده كانت محجوبة
عن `stylebox.online` بسياسة الشبكة، فما قدرتش تجرّب الـ endpoint):

1. **الإضافة اتوقفت / المسار اتغيّر** — ساعتها WP REST بيرجّع 404 بكود
   `rest_no_route` **لكل** نداء. ده بيفسّر إن الاتنين وقعوا في نفس الدقيقة
   رغم اختلاف الـ endpoint والسر، وإن `sku_mismatch` وقفت هي كمان (آخر صف
   09-09 04:37) — يعني **مافيش ولا نداء بيعدّي** بقاله يوم، مش variants
   متفرقة. **ده الأرجح.**
2. **الـ variations اتعملت من جديد** (IDs جديدة) فقيم
   `custom.wordpress_variation_id` على شوبيفاي بقت بتشاور على صفوف مامضتش.

**التفرقة بقت أوتوماتيكية من 10-09-2026:** `wcGetVariationStock` بقت تفرّق
بين 404 بكود `rest_no_route` (بترمي ⇒ `unexpected_error` برسالة صريحة إن
الـ endpoint غايب) و404 عادي (⇒ `wp_variation_not_found` زي الأول). يعني
أول تسليمة بعد النشر هتقول أي احتمال هو الصح من غير أي تخمين.

**تشخيص يدوي فوري (٣٠ ثانية)، من غير انتظار النشر:**

```
افتح https://stylebox.online/wp-json/ecommoda/v1  في المتصفح
  ردّ فيه routes  ⇒ الإضافة شغّالة  ⇒ الاحتمال (٢)
  404 rest_no_route ⇒ الإضافة واقفة ⇒ الاحتمال (١)
```

لو طلع الاحتمال (٢): **مفيش تعديل كود بيصلحه** — القيم على شوبيفاي هي
اللي محتاجة تحديث.

## مسائل مفتوحة

- **تسجيل الـ ١٠ `type` الناقصين في `ecommoda-constants` §7** — القيم اللي
  بتتكتب فعليًا وناقصة: `gtin_mismatch` · `wp_variation_not_found` ·
  `wp_update_failed` · `variant_not_found` · `location_skipped` ·
  `stale_event_skipped` · `no_triggered_at_header` · `empty_payload_bug` ·
  `hmac_failed` · `logout`.
- **تضييق الـ Build watch paths** على `index.js` + `wrangler.toml`
  (⚠️ بقى فيه `test.mjs` و`check-html.mjs` في الجذر — ملفات فحص مالهاش أي
  علاقة بالنشر، فتضييق المسارات بقى أنفع من الأول)
  (`ecommoda-tool-migration-playbook` §13-ب) — لسه ما اتعملش. لو اتعمل، لازم
  الاختبارين (السلبي والإيجابي)، والتضييق يتوثّق هنا.
- **إسقاط `SHOPIFY_WEBHOOK_SECRET`** بعد إثبات إن كل التسليمات بقت
  `signedWith=CLIENT_SECRET` — الاستعلام والخطوات في «نظام الويبهوك» فوق.
  ده آخر بند في النقل ولسه مفتوح بوعي.
- **ضوضاء `not_linked_yet`** — ٩٬٤٥٤ صف (أكبر نوع في الأداة) وكل واحد فيهم
  كلّف استعلام GraphQL كامل. `INVENTORY_LEVELS_UPDATE` مايقدرش يفلترها من
  عند شوبيفاي (مافيش metafields في الـ payload)، فالحل لو اتقرر: خنق
  التسجيل في الكود (سجّل مرة واحدة لكل variant لحد ما حالة الربط تتغيّر).
  **ما اتعملش** — بيقلّل قابلية الملاحظة، ومحتاج قرار.
- ✅ **اتقفل 21-11-2026:** «مافيش إعادة مزامنة يدوية» — اتضافت المزامنة الشاملة (`bulk_sync_all`) بطلب صريح من أحمد، والعقد اتحدّث
  في أول الملف وفي «عن الأداة». ⚠️ **الشاملة مابتصلحش** عطل ووردبريس 404 لو لسه قايم — هتطلّع `wp_variation_not_found`/`sku_mismatch` صفوف بدل ما تخبّيهم.
- **إعادة تسمية الـ Worker** مؤجَّلة بقرار المشروع (§1 قرار ٦).


آخر تحديث: 28-12-2026 — v3.9.0: مطابقة `ecommoda-worker-builder` v4.6.1 — `diag` + سطري التطبيق والإصدار الفعلي · clamp لـ `limit`/`offset` في `get_logs` (السالب كان بيعدّي لـ SQL) · مسار `/webhook` (HMAC) والـ cron ما اتلمسوش. · 08-12-2026 — v3.8.0: نشر المنتج تاني لما المخزون يرجع (ويبهوك + شاملة + طابور) + `REPUBLISH_ON_RESTOCK`. · 08-12-2026 — v3.7.1: المسودة في المزامنة الشاملة (إجمالي المنتج من `totalInventory`). · 08-12-2026 — v3.7.0: الويبهوك `products/update` + كاش آخر كمية + مسودة المنتج لو كل مقاساته ٠ + `product-status` على ووردبريس + الواجهة v2.6.0. · 07-12-2026 — v3.6.0: زرار 🚨 مسح السجلات + `delete_logs` + الاسم «مزامنة المخزون». · 07-12-2026 — v3.5.0: Cron ١٥ دقيقة + خنق `not_linked_yet` ٢٤ س + شيل السر القديم + كارت الطابور في الواجهة v2.3.0. · 02-12-2026 — v3.4.0: أعطال الموقع العابرة (52x/5xx/شبكة) بتدخل طابور الإعادة بدل ما تضيع (حادث 525) + نوع سجل `wp_unavailable_queued`. · 30-11-2026 — v3.3.0: الويبهوك بنداء دفعات واحد + طابور إعادة لـ 429 + Cron كل ساعة · الواجهة v2.2.1: نافذة الإعدادات بتتمرّر (فحص النظام)

</div>
