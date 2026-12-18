import {
  AlertTriangle,
  Ban,
  Clock,
  Home,
  Link2Off,
  PauseCircle,
  RefreshCw,
} from 'lucide-react';
import type {VisitorPageStatus} from '../../types/visitor';

export function CarVisitorLoadingState() {
  return (
    <div
      className="py-6"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="qreza-vehicle-showcase">
        <div className="qreza-ambient-beam" aria-hidden="true" />
        <div className="h-24 w-48 animate-pulse rounded-2xl bg-[#1D1D1D]" />
      </div>

      <div className="mb-6 space-y-2 text-center">
        <div className="mx-auto h-6 w-36 animate-pulse rounded-lg bg-[#1D1D1D]" />
        <div className="mx-auto h-4 w-64 max-w-full animate-pulse rounded-md bg-[#161616]" />
      </div>

      <div className="qreza-vehicle-card space-y-3">
        <div className="h-4 w-32 animate-pulse rounded bg-[#242424]" />
        <div className="h-10 w-full animate-pulse rounded-xl bg-[#141414]" />
        <div className="h-10 w-full animate-pulse rounded-xl bg-[#141414]" />
      </div>

      <div className="space-y-3">
        <div className="h-16 w-full animate-pulse rounded-[14px] bg-[#1D1D1D]" />
        <div className="h-16 w-full animate-pulse rounded-[14px] bg-[#1D1D1D]" />
        <div className="h-16 w-full animate-pulse rounded-[14px] bg-[#1D1D1D]" />
        <div className="h-16 w-full animate-pulse rounded-[14px] bg-[#1D1D1D]" />
      </div>

      <p className="mt-5 text-center text-sm text-[#9A968F]">
        جاري التحقق من رابط السيارة وتجهيز خيارات التواصل...
      </p>
    </div>
  );
}

interface ErrorStateProps {
  status: Exclude<VisitorPageStatus, 'loading' | 'valid'>;
  onRetry?: () => void;
  onReturnHome?: () => void;
}

export function CarVisitorErrorState({
  status,
  onRetry,
  onReturnHome,
}: ErrorStateProps) {
  const config = (() => {
    switch (status) {
      case 'session_expired':
        return {
          icon: Clock,
          iconClass: 'border-[rgba(212,175,98,0.4)] bg-[rgba(212,175,98,0.14)] text-[#E8CD8C]',
          title: 'انتهت مهلة عرض بيانات السيارة',
          description:
            'انتهت مهلة عرض بيانات السيارة. يرجى مسح رمز QR مرة أخرى لعرض البيانات.',
          canRetry: false,
          canGoHome: true,
        };
      case 'invalid_or_not_found':
        return {
          icon: Link2Off,
          iconClass: 'border-[rgba(212,175,98,0.22)] bg-[rgba(212,175,98,0.08)] text-[#D4AF62]',
          title: 'الرابط غير صحيح أو غير موجود',
          description:
            'تعذر العثور على صفحة سيارة مطابقة لهذا الرابط. تأكد من مسح رمز QR الصحيح المثبت على السيارة.',
          canRetry: false,
          canGoHome: true,
        };
      case 'inactive_or_suspended':
        return {
          icon: PauseCircle,
          iconClass: 'border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.12)] text-[#E8CD8C]',
          title: 'هذا الكارت غير نشط أو موقوف حاليًا',
          description:
            'أوقف مالك الكارت استقبال التنبيهات مؤقتًا أو أن هذا الكارت لم يعد مفعلًا في الوقت الحالي.',
          canRetry: false,
          canGoHome: true,
        };
      case 'visitor_blocked':
        return {
          icon: Ban,
          iconClass: 'border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] text-[#C95B5B]',
          title: 'تعذر إتاحة هذه الصفحة حاليًا',
          description:
            'تم تقييد الوصول لإرسال التنبيهات مؤقتًا وفق ضوابط الحماية ومنع إساءة الاستخدام.',
          canRetry: false,
          canGoHome: true,
        };
      case 'server_unavailable':
      default:
        return {
          icon: AlertTriangle,
          iconClass: 'border-[rgba(212,175,98,0.28)] bg-[rgba(212,175,98,0.1)] text-[#D4AF62]',
          title: 'تعذر الاتصال بالخادم حاليًا',
          description:
            'حدث تعذر مؤقت أثناء تحميل بيانات صفحة السيارة. يُرجى التحقق من اتصالك بالإنترنت والمحاولة مرة أخرى.',
          canRetry: true,
          canGoHome: true,
        };
    }
  })();

  const Icon = config.icon;

  return (
    <div className="py-8">
      <section className="qreza-vehicle-card text-center" role="alert" aria-live="assertive">
        <div
          className={`mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border ${config.iconClass}`}
        >
          <Icon className="h-7 w-7" aria-hidden="true" />
        </div>

        <h1 className="text-balance text-xl font-extrabold text-[#F2F0EB] sm:text-2xl">
          {config.title}
        </h1>

        <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-[#9A968F]">
          {config.description}
        </p>

        {status === 'session_expired' && (
          <p className="mt-3 text-xs text-[#D4AF62]">
            سيتم نقلك إلى الصفحة الرئيسية تلقائيًا...
          </p>
        )}

        <div className="mt-6 flex flex-col gap-3">
          {config.canRetry && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="qreza-gold-btn text-[0.95rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>إعادة المحاولة</span>
            </button>
          )}

          {config.canGoHome && onReturnHome && (
            <button
              type="button"
              onClick={onReturnHome}
              className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[14px] border border-[rgba(212,175,98,0.35)] bg-[#141414] px-4 py-2.5 text-[0.9rem] font-bold text-[#E8CD8C] transition-colors hover:border-[#D4AF62] hover:bg-[rgba(212,175,98,0.1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
              <span>العودة إلى الصفحة الرئيسية</span>
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
