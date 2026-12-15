import {ShieldCheck, X} from 'lucide-react';
import {useState} from 'react';
import {QrezaBrandMark} from './QrezaBrandMark';

export function VisitorHeader() {
  const [infoOpen, setInfoOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-30 h-14 border-b border-slate-200/90 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <a
            href="/"
            aria-label="الصفحة الرئيسية لمنصة QREZA"
            className="inline-flex min-h-[44px] items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F]"
          >
            <QrezaBrandMark />
          </a>

          <button
            type="button"
            onClick={() => setInfoOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F] whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="h-4 w-4 text-[#0D7A5F]" aria-hidden="true" />
            <span>خصوصية الزائر</span>
          </button>
        </div>
      </header>

      {infoOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="privacy-modal-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          onClick={() => setInfoOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2
                id="privacy-modal-title"
                className="font-display text-lg font-bold text-slate-900"
              >
                خصوصية التواصل عبر QREZA
              </h2>
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                aria-label="إغلاق نافذة الخصوصية"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-3 text-sm leading-relaxed text-slate-600">
              <p>
                تتيح لك هذه الصفحة التواصل السريع مع مالك السيارة أو إرسال تنبيه فوري دون الحاجة إلى إنشاء حساب أو تثبيت تطبيق.
              </p>
              <p>
                لا يكشف إرسال التنبيه هويتك أو رقم هاتفك لمالك السيارة، ولا يظهر رقم هاتف المالك إلا إذا اختار إتاحته للعامة صراحةً.
              </p>
            </div>

            <div className="mt-6">
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
              >
                فهمت
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
