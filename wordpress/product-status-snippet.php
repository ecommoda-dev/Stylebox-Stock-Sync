// ══════════════════════════════════════════════════════════════════════
// EcomModa — endpoint المسودة: POST /wp-json/ecommoda/v1/product-status
// الإصدار: v1.1.0 — 08-12-2026 (يخدم stylebox-stock-sync-worker v3.8.0 — «كل المقاسات ٠ ⇒ مسودة» + «رجع مخزون ⇒ نشر تاني»)
//
// ⚠️ للّصق في WPCode (سنيپت `EcomModa – MCP Abilities`) — WPCode بيضيف <?php لوحده،
//    فالملف ده **من غير** <?php عن قصد. متلزقش <?php.
// ⚠️ حطّه **جوّه نفس** add_action( 'rest_api_init', function () { ... } ) اللي فيها route
//    `variation-stocks` — لأنه بيستخدم نفس $permission_check (hash_equals على هيدر X-EcomModa-Secret).
//    لو اتلصق برّه الـ closure ده، $permission_check مش معرّف → الـ route بيرد 401 دايمًا
//    (fail-closed — مفيش وضع بيفتح من غير سر).
// ⚠️ مفيش سر في الملف ده.
//
// العقد:
//   body : { items: [{ product_id, variation_ids[], status:'draft',   require_zero_stock:true }] }   (≤ 20 item)
//          { items: [{ product_id, variation_ids[], status:'publish', require_in_stock:true  }] }   ← v1.1.0
//   reply: { success, summary, results[] } — نتيجة لكل item **بنفس ترتيب المدخلات** (+ index + product_id)
//          status: drafted | published | unchanged | not_found | variation_mismatch | stock_not_zero |
//                  stock_zero | not_drafted_by_sync | bad_request | save_failed
//          (HTTP 200 حتى لو فيه items فاشلة — الفشل الجزئي مش خطأ HTTP)
//
// الضمانات (السيرفر هو آخر خط دفاع — مش بنعتمد على الـ Worker):
//   1) المنتج لازم يكون variable ومنشور (publish). غير كده ⇒ unchanged (مابنلمسوش: مسودة/خاص/معلّق/في الانتظار).
//   2) كل variation_ids لازم تكون مقاسات تابعة للمنتج ده فعلًا ⇒ وإلا variation_mismatch (حماية من metafield غلط).
//   3) require_zero_stock: **كل** مقاسات المنتج على الموقع (مش اللي في الطلب بس) لازم تكون ≤ ٠.
//      مقاس بإدارة مخزون مقفولة وحالته instock يتحسب «فيه مخزون» (مجهول ≠ صفر) ⇒ stock_not_zero.
//   4) الحالات المسموحة 'draft' و'publish' بس — مفيش حذف ولا trash.
//   5) (v1.1.0) النشر التاني 'publish' بيرفض إلا لو المنتج **مسودة** + **اتحوّل مسودة من الأداة دي** (علامة meta
//      `_ec_drafted_by_stock_sync` بتتكتب وقت المسودة) — منتج اتعمله مسودة بإيدك مش بيتنشر غلط أبدًا
//      (⇒ not_drafted_by_sync) + لازم مقاس واحد على الأقل فيه مخزون على الموقع (⇒ وإلا stock_zero).
//      ⚠️ المنتجات اللي اتحوّلت مسودة **قبل** v1.1.0 مالهاش العلامة ⇒ مش بتتنشر تلقائي (يدوي مرة واحدة).
// ══════════════════════════════════════════════════════════════════════

register_rest_route( 'ecommoda/v1', '/product-status', array(
    'methods'             => 'POST',
    'permission_callback' => isset( $permission_check ) ? $permission_check : '__return_false',
    'callback'            => function ( WP_REST_Request $req ) {

        $items = $req->get_param( 'items' );
        if ( ! is_array( $items ) || empty( $items ) ) {
            return new WP_REST_Response( array( 'code' => 'ec_bad_request', 'message' => 'items مطلوبة (مصفوفة غير فاضية)' ), 400 );
        }
        if ( count( $items ) > 20 ) {
            return new WP_REST_Response( array( 'code' => 'ec_bad_request', 'message' => 'الحد الأقصى 20 item في النداء الواحد' ), 400 );
        }

        $results = array();
        $summary = array(
            'total' => count( $items ), 'drafted' => 0, 'published' => 0, 'unchanged' => 0, 'not_found' => 0,
            'variation_mismatch' => 0, 'stock_not_zero' => 0, 'stock_zero' => 0, 'not_drafted_by_sync' => 0,
            'bad_request' => 0, 'save_failed' => 0,
        );

        $pos_int = function ( $v ) {
            if ( is_int( $v ) && $v > 0 ) { return $v; }
            if ( is_string( $v ) && ctype_digit( $v ) && (int) $v > 0 ) { return (int) $v; }
            return null;
        };

        foreach ( array_values( $items ) as $idx => $it ) {
            $pid_raw = ( is_array( $it ) && isset( $it['product_id'] ) ) ? $it['product_id'] : null;
            $row = array( 'index' => $idx, 'product_id' => is_numeric( $pid_raw ) ? (int) $pid_raw : 0 );

            try {
                // 1) تحقق الشكل
                $pid    = $pos_int( $pid_raw );
                $vids_r = ( is_array( $it ) && isset( $it['variation_ids'] ) && is_array( $it['variation_ids'] ) ) ? $it['variation_ids'] : null;
                $vids   = array();
                if ( $vids_r !== null ) {
                    foreach ( $vids_r as $x ) { $n = $pos_int( $x ); if ( $n === null ) { $vids = null; break; } $vids[] = $n; }
                }
                $status = ( is_array( $it ) && isset( $it['status'] ) ) ? $it['status'] : null;
                if ( $pid === null || $vids === null || empty( $vids ) || ( $status !== 'draft' && $status !== 'publish' ) ) {
                    $row['status']  = 'bad_request';
                    $row['message'] = 'product_id رقم صحيح، variation_ids مصفوفة أرقام غير فاضية، status لازم تكون "draft" أو "publish"';
                    $summary['bad_request']++;
                    $results[] = $row;
                    continue;
                }
                $row['product_id'] = $pid;
                $require_zero     = ! array_key_exists( 'require_zero_stock', $it ) || (bool) $it['require_zero_stock'];
                $require_in_stock = ! array_key_exists( 'require_in_stock', $it ) || (bool) $it['require_in_stock'];

                // 2) المنتج لازم يكون variable
                $p = wc_get_product( $pid );
                if ( ! $p || ! ( $p instanceof WC_Product_Variable ) ) {
                    $row['status']  = 'not_found';
                    $row['message'] = 'المنتج مش موجود أو مش منتج متغيّر (variable)';
                    $summary['not_found']++;
                    $results[] = $row;
                    continue;
                }

                // 3) المقاسات لازم تكون تابعة للمنتج ده
                $children = array_map( 'intval', $p->get_children() );
                $foreign  = array_values( array_diff( $vids, $children ) );
                if ( ! empty( $foreign ) ) {
                    $row['status']  = 'variation_mismatch';
                    $row['message'] = 'مقاسات مش تابعة للمنتج: ' . implode( ',', $foreign );
                    $summary['variation_mismatch']++;
                    $results[] = $row;
                    continue;
                }

                // 3.5) نشر تاني (v1.1.0): مسودة + اتعملت من الأداة + فيه مخزون على الموقع
                if ( $status === 'publish' ) {
                    $cur = $p->get_status( 'edit' );
                    if ( $cur !== 'draft' ) {
                        $row['status']  = 'unchanged';
                        $row['message'] = 'المنتج مش مسودة (' . $cur . ') — ماتغيّرش';
                        $summary['unchanged']++;
                        $results[] = $row;
                        continue;
                    }
                    if ( ! get_post_meta( $pid, '_ec_drafted_by_stock_sync', true ) ) {
                        $row['status']  = 'not_drafted_by_sync';
                        $row['message'] = 'المنتج مسودة بس مش من مزامنة المخزون (اتعمل مسودة يدوي) — ماتنشرش';
                        $summary['not_drafted_by_sync']++;
                        $results[] = $row;
                        continue;
                    }
                    if ( $require_in_stock ) {
                        $has_stock = false;
                        foreach ( $children as $cid ) {
                            $c = wc_get_product( $cid );
                            if ( ! $c || ! ( $c instanceof WC_Product_Variation ) ) { continue; }
                            if ( $c->get_manage_stock( 'edit' ) ) {
                                $q = $c->get_stock_quantity( 'edit' );
                                if ( $q !== null && $q !== '' && (int) $q > 0 ) { $has_stock = true; break; }
                            } elseif ( $c->get_stock_status( 'edit' ) === 'instock' ) {
                                $has_stock = true; break;
                            }
                        }
                        if ( ! $has_stock ) {
                            $row['status']  = 'stock_zero';
                            $row['message'] = 'مفيش ولا مقاس فيه مخزون على الموقع لسه (المزامنة ماوصلتش) — ماتنشرش';
                            $summary['stock_zero']++;
                            $results[] = $row;
                            continue;
                        }
                    }
                    $p->set_status( 'publish' );
                    $p->save();
                    delete_post_meta( $pid, '_ec_drafted_by_stock_sync' );
                    wc_delete_product_transients( $pid );
                    $row['status'] = 'published';
                    $summary['published']++;
                    $results[] = $row;
                    continue;
                }

                // 4) مش منشور أصلًا ⇒ مابنلمسوش
                if ( $p->get_status( 'edit' ) !== 'publish' ) {
                    $row['status']  = 'unchanged';
                    $row['message'] = 'المنتج مش منشور (' . $p->get_status( 'edit' ) . ') — ماتغيّرش';
                    $summary['unchanged']++;
                    $results[] = $row;
                    continue;
                }

                // 5) كل مقاسات المنتج على الموقع ≤ 0 (مش اللي في الطلب بس)
                if ( $require_zero ) {
                    $offenders = array();
                    foreach ( $children as $cid ) {
                        $c = wc_get_product( $cid );
                        if ( ! $c || ! ( $c instanceof WC_Product_Variation ) ) { continue; }
                        if ( $c->get_manage_stock( 'edit' ) ) {
                            $q = $c->get_stock_quantity( 'edit' );
                            if ( $q !== null && $q !== '' && (int) $q > 0 ) { $offenders[] = $cid; }
                        } elseif ( $c->get_stock_status( 'edit' ) === 'instock' ) {
                            $offenders[] = $cid;   // مخزون مش مُدار + instock = مجهول مش صفر
                        }
                    }
                    if ( ! empty( $offenders ) ) {
                        $row['status']  = 'stock_not_zero';
                        $row['message'] = 'مقاسات لسه فيها مخزون على الموقع: ' . implode( ',', $offenders );
                        $summary['stock_not_zero']++;
                        $results[] = $row;
                        continue;
                    }
                }

                // 6) مسودة
                $p->set_status( 'draft' );
                $p->save();
                update_post_meta( $pid, '_ec_drafted_by_stock_sync', gmdate( 'c' ) );   // علامة: اتعمل مسودة من الأداة (شرط النشر التاني)
                wc_delete_product_transients( $pid );

                $row['status'] = 'drafted';
                $summary['drafted']++;
                $results[] = $row;

            } catch ( Throwable $e ) {
                $row['status']  = 'save_failed';
                $row['message'] = $e->getMessage();
                $summary['save_failed']++;
                $results[] = $row;
            }
        }

        return new WP_REST_Response( array( 'success' => true, 'summary' => $summary, 'results' => $results ), 200 );
    },
) );
