import {
  AlertTriangle,
  Ban,
  Link2Off,
  PauseCircle,
  RefreshCw,
} from 'lucide-react';
import type {VisitorPageStatus} from '../../types/visitor';

export function CarVisitorLoadingState() {
  return (
    <div
      className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-10"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="mb-6 space-y-2.5">
        <div className="h-7 w-64 max-w-full animate-pulse rounded-lg bg-slate-200/80" />
        <div className="h-4 w-48 max-w-full animate-pulse rounded-md bg-slate-200/60" />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 lg:col-span-5">
          <div className="space-y-4">
            <div className="h-5 w-36 animate-pulse rounded-md bg-slate-200/80" />
            <div className="h-12 w-full animate-pulse rounded-xl bg-slate-100" />
            <div className="h-12 w-full animate-pulse rounded-xl bg-slate-100" />
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 lg:col-span-7">
          <div className="space-y-3">
            <div className="h-5 w-44 animate-pulse rounded-md bg-slate-200/80" />
            <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100" />
            <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100" />
            <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100" />
            <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100" />
          </div>
        </div>
      </div>

      <p className="mt-6 text-center text-sm text-slate-500">
        جاري التحقق من رابط السيارة وتجهيز خيارات التواصل...
      </p>
    </div>
  );
}

interface ErrorStateProps {
  status: Exclude<VisitorPageStatus, 'loading' | 'valid'>;
  onRetry?: () => void;
}

export function CarVisitorErrorState({status, onRetry}: ErrorStateProps) {
  const config = (() => {
    switch (status) {
      case 'invalid_or_not_found':
        return {
          icon: Link2Off,
          iconClass: 'bg-slate-100 text-slate-700',
          title: 'الرابط غير صحيح أو غير موجود',
          description:
            'تعذر العثور على صفحة سيارة مطابقة لهذا الرابط. تأكد من مسح رمز QR الصحيح المثبت على السيارة.',
          canRetry: false,
        };
      case 'inactive_or_suspended':
        return {
          icon: PauseCircle,
          iconClass: 'bg-amber-50 text-amber-700',
          title: 'هذا الكارت غير نشط أو موقوف حاليًا',
          description:
            'أوقف مالك الكارت استقبال التنبيهات مؤقتًا أو أن هذا الكارت لم يعد مفعلًا في الوقت الحالي.',
          canRetry: false,
        };
      case 'visitor_blocked':
        return {
          icon: Ban,
          iconClass: 'bg-red-50 text-red-700',
          title: 'تعذر إتاحة هذه الصفحة حاليًا',
          description:
            'تم تقييد الوصول لإرسال التنبيهات مؤقتًا وفق ضوابط الحماية ومنع إساءة الاستخدام.',
          canRetry: false,
        };
      case 'server_unavailable':
      default:
        return {
          icon: AlertTriangle,
          iconClass: 'bg-slate-100 text-slate-700',
          title: 'تعذر الاتصال بالخادم حاليًا',
          description:
            'حدث تعذر مؤقت أثناء تحميل بيانات صفحة السيارة. يُرجى التحقق من اتصالك بالإنترنت والمحاولة مرة أخرى.',
          canRetry: true,
        };
    }
  })();

  const Icon = config.icon;

  return (
    <div className="mx-auto flex w-full max-w-xl px-4 py-10 sm:px-6 sm:py-16">
      <section className="w-full rounded-2xl border border-slate-200 bg-white p-6 text-center sm:p-8">
        <div
          className={`mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl ${config.iconClass}`}
        >
          <Icon className="h-7 w-7" aria-hidden="true" />
        </div>

        <h1 className="font-display text-balance text-xl font-bold text-slate-900 sm:text-2xl">
          {config.title}
        </h1>

        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
          {config.description}
        </p>

        {config.canRetry && onRetry && (
          <div className="mt-6">
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
