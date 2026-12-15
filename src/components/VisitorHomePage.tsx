import {BellRing, Link2Off, QrCode, ShieldCheck} from 'lucide-react';

export function VisitorHomePage() {
  return (
    <div className="py-6">
      <section className="qreza-vehicle-card">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[rgba(212,175,98,0.22)] bg-[rgba(212,175,98,0.1)] text-[#D4AF62]">
          <QrCode className="h-6 w-6" aria-hidden="true" />
        </div>

        <h1 className="mt-5 text-balance text-2xl font-extrabold text-[#F2F0EB]">
          صفحة الزوار العامة لمنصة QREZA
        </h1>

        <p className="mt-3 text-sm leading-relaxed text-[#9A968F]">
          تُفتح صفحة التواصل الخاصة بالسيارة مباشرةً عند مسح رمز QR المثبت على المركبة عبر كاميرا الهاتف، دون الحاجة إلى تسجيل دخول أو تثبيت أي تطبيق.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-3 border-t border-[rgba(255,255,255,0.06)] pt-5">
          <div className="rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] p-4">
            <div className="flex items-center gap-2.5 text-sm font-bold text-[#E8CD8C]">
              <BellRing className="h-4 w-4 shrink-0 text-[#D4AF62]" aria-hidden="true" />
              <span>تنبيهات فورية ومجهولة الهوية</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[#9A968F]">
              يمكن للزائر إرسال تنبيه واضح لمالك السيارة عند إعاقة الطريق أو ترك الأنوار مضاءة دون كشف هويته أو رقم هاتفه.
            </p>
          </div>

          <div className="rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] p-4">
            <div className="flex items-center gap-2.5 text-sm font-bold text-[#E8CD8C]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#D4AF62]" aria-hidden="true" />
              <span>حماية خصوصية المالك</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[#9A968F]">
              لا يظهر رقم هاتف المالك في صفحة الزائر إلا بعد اختياره الصريح لإتاحة الاتصال العام عبر المنصة.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

export function VisitorNotFoundPage() {
  return (
    <div className="py-8">
      <section className="qreza-vehicle-card text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-[rgba(212,175,98,0.22)] bg-[rgba(212,175,98,0.08)] text-[#D4AF62]">
          <Link2Off className="h-7 w-7" aria-hidden="true" />
        </div>
        <h1 className="text-balance text-xl font-extrabold text-[#F2F0EB]">
          الصفحة المطلوبة غير موجودة
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-[#9A968F]">
          للانتقال إلى صفحة سيارة، يُرجى مسح رمز QR المطبوع على المركبة لفتح الرابط المخصص لها مباشرةً.
        </p>
      </section>
    </div>
  );
}
