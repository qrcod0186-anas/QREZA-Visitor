# التعديل المطلوب على Edge Function الفعلية: `submit-car-visitor-alert`

> **تنبيه مهم:** الكود الفعلي لدالة `submit-car-visitor-alert` غير موجود داخل مستودع `QREZA-Visitor` (حيث يستضيفه مشروع Supabase `upelseojppxdafoahudi` / مستودع الواجهة الخلفية المنفصل). التزامًا بعدم افتراض أسماء جداول الكروت أو التنبيهات غير الموجودة في هذا المستودع، هذا المستند يوضح نقطة الدمج الدقيقة التي يجب تطبيقها على الملف الفعلي بعد فحصه.

---

## ما تم تجهيزه بالفعل في Cloudflare (`functions/api/public/car/alert.ts`)
1. عند تفعيل `SUPABASE_CAR_SESSIONS_ENABLED="true"`، يرسل وسيط Cloudflare إلى `submit-car-visitor-alert` الحقل:
   - `session_token_hash` (SHA-256 hex بطول 64 محرفًا) **فقط** — ولا يرسل `card_token` أو `token` الخام إطلاقًا.
2. لا يقوم وسيط Cloudflare بتكرار التحقق عبر `get-car-view-session` قبل `submit-car-visitor-alert`؛ ليتم التحقق النهائي الذري مرة واحدة داخل Supabase نفسها دون استهلاك مزدوج للحدود.

---

## المتطلبات الـ 10 الواجب تطبيقها داخل الملف الفعلي `submit-car-visitor-alert/index.ts`

1. **تحديد حجم جسم الطلب وفحص JSON** (`<= 16 KB` مثلًا) وإرجاع `413` / `400` عند الإدخالات الشاذة.
2. **في الوضع المركزي، إلزام وجود `session_token_hash` بنمط `^[a-f0-9]{64}$` ورفض `card_token` وحده:**
   ```ts
   const HASH_REGEX = /^[a-f0-9]{64}$/;
   const sessionTokenHash =
     typeof body.session_token_hash === 'string' ? body.session_token_hash.trim() : '';

   if (!HASH_REGEX.test(sessionTokenHash)) {
     return new Response(JSON.stringify({ status: 'session_expired' }), {
       status: 410,
       headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
     });
   }
   ```
3. **التحقق الذري من الجلسة في قاعدة البيانات قبل Turnstile أو إرسال التنبيه عبر `verify_car_view_session`:**
   ```ts
   const { data: sessionRows, error: sessionErr } = await admin.rpc(
     'verify_car_view_session',
     { p_session_token_hash: sessionTokenHash }
   );

   if (sessionErr) {
     return new Response(JSON.stringify({ status: 'server_unavailable' }), {
       status: 503,
       headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
     });
   }

   const session = Array.isArray(sessionRows) ? sessionRows[0] : sessionRows;
   if (!session || session.is_valid !== true || typeof session.card_token_hash !== 'string') {
     return new Response(JSON.stringify({ status: 'session_expired' }), {
       status: 410,
       headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
     });
   }
   ```
4. **استخراج الكارت من `session.card_token_hash` الموثوق في قاعدة البيانات:**
   - استخدم `session.card_token_hash` للبحث عن سجل الكارت الفعلي في جدول الكروت داخل `submit-car-visitor-alert`، وتجاهل تمامًا أي `card_token` قادم من الطلب.
5. **عدم السماح بالتنبيه عند انتهاء الجلسة أو إلغائها أو عدم وجودها (`410 session_expired`)**.
6. **الإبقاء الكامل على الحماية القائمة دون تغيير:**
   - التحقق من **Turnstile** (`turnstile_token`).
   - تطبيق **Rate Limiting** و**Duplicate Cooldown** و**`visitor_key`**.
   - حفظ وإرسال التنبيه للمالك بجميع أنواع التنبيهات الحالية (`blocking_road`, `lights_on`, `doors_open`, `vehicle_damaged`, `other`) وإعادة أكواد الحالة المعتادة (`200 ok`, `429 rate_limited`, `429 duplicate_cooldown`, `403 security_failed` / `blocked_visitor`).
7. **عدم كشف `SUPABASE_SERVICE_ROLE_KEY`** في أي استجابة أو ترويسة عائدة للعميل.
