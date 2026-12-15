import {BellRing, Link2Off, QrCode, ShieldCheck} from 'lucide-react';

export function VisitorHomePage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 sm:py-14">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-10">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-[#0D7A5F]">
          <QrCode className="h-6 w-6" aria-hidden="true" />
        </div>

        <h1 className="mt-5 font-display text-balance text-2xl font-bold text-slate-900 sm:text-3xl">
          صفحة الزوار العامة لمنصة QREZA
        </h1>

        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-600 sm:text-base">
          تُفتح صفحة التواصل الخاصة بالسيارة مباشرةً عند مسح رمز QR المثبت على المركبة عبر كاميرا الهاتف، دون الحاجة إلى تسجيل دخول أو تثبيت أي تطبيق.
        </p>

        <div className="mt-8 grid grid-cols-1 gap-4 border-t border-slate-100 pt-6 sm:grid-cols-2">
          <div className="rounded-xl bg-slate-50 p-4">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
              <BellRing className="h-4 w-4 text-[#0D7A5F]" aria-hidden="true" />
              <span>تنبيهات فورية ومجهولة الهوية</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 sm:text-sm">
              يمكن للزائر إرسال تنبيه واضح لمالك السيارة عند إعاقة الطريق أو ترك الأنوار مضاءة دون كشف هويته أو رقم هاتفه.
            </p>
          </div>

          <div className="rounded-xl bg-slate-50 p-4">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-[#0D7A5F]" aria-hidden="true" />
              <span>حماية خصوصية المالك</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 sm:text-sm">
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
    <div className="mx-auto flex w-full max-w-xl px-4 py-10 sm:px-6 sm:py-16">
      <section className="w-full rounded-2xl border border-slate-200 bg-white p-6 text-center sm:p-8">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-700">
          <Link2Off className="h-7 w-7" aria-hidden="true" />
        </div>
        <h1 className="font-display text-balance text-xl font-bold text-slate-900 sm:text-2xl">
          الصفحة المطلوبة غير موجودة
        </h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
          للانتقال إلى صفحة سيارة، يُرجى مسح رمز QR المطبوع على المركبة لفتح الرابط المخصص لها مباشرةً.
        </p>
      </section>
    </div>
  );
}
