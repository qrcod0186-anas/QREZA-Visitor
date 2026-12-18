# التعديل المقترح على Edge Function الحالية: `submit-car-visitor-alert`

> **للمراجعة فقط:** لم يتم تعديل أو نشر أي Edge Function على قاعدة Supabase DEV (`upelseojppxdafoahudi`).

## التغييرات المطلوبة في `submit-car-visitor-alert`

عند تفعيل نظام الجلسات المركزي (`SUPABASE_CAR_SESSIONS_ENABLED="true"` في Cloudflare Pages)، يرسل وسيط `/api/public/car/alert` الحقل:
- `session_token_hash` (64-char SHA-256 hex) بدل `card_token` الخام.

### الخطوات المطلوبة داخل `submit-car-visitor-alert`:

1. **إلزام وجود `session_token_hash` (ورفض `card_token` وحده بعد القطع النهائي):**
   - إذا لم يُمرّر `session_token_hash` بنمط `^[a-f0-9]{64}$` يُعاد `410 { status: "session_expired" }`.
2. **التحقق من صلاحية الجلسة أولًا وقبل أي إجراء عبر RPC `verify_car_view_session`:**
   ```ts
   const { data: sessionRows, error: sessionErr } = await admin.rpc(
     'verify_car_view_session',
     { p_session_token_hash: sessionTokenHash }
   );
   const session = Array.isArray(sessionRows) ? sessionRows[0] : sessionRows;
   if (sessionErr || !session || session.is_valid !== true || !session.card_token_hash) {
     return new Response(JSON.stringify({ status: 'session_expired' }), {
       status: 410,
       headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
     });
   }
   ```
3. **ربط الكارت عبر `session.card_token_hash`:**
   - استخدام `session.card_token_hash` المخزن في الخادم للبحث عن الكارت في جدول بطاقات السيارات بدلًا من طلب `card_token` الخام من المتصفح.
4. **الحفاظ الكامل على الحماية القائمة:**
   - التحقق من **Turnstile** (`turnstile_token`).
   - تطبيق **Rate Limiting** و **Duplicate Cooldown** بناءً على `visitor_key` و`card_id`.
   - إرسال التنبيه للمالك وإعادة `{ status: 'ok' }` أو أكواد الخطأ المعتادة (`429 rate_limited`, `429 duplicate_cooldown`, `403 blocked`, `403 security_failed`).
