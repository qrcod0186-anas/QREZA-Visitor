import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Home,
  Link2Off,
  PauseCircle,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {useId, useRef, useState} from 'react';
import {TurnstileWidget} from '../../components/TurnstileWidget';
import {submitCarVisitorUnblockRequest} from '../../lib/carServiceApi';
import {getOrCreateVisitorKey} from '../../lib/visitorIdentity';
import type {UnblockRequestOutcomeStatus, VisitorPageStatus} from '../../types/visitor';

export const BLOCKED_VISITOR_MESSAGE =
  'تم تقييد وصولك إلى هذا الكارت. تم حظر وصولك إلى بيانات هذه السيارة بسبب مخالفة معايير الاستخدام. إذا كنت ترى أن الحظر تم عن طريق الخطأ، يمكنك تقديم طلب مراجعة إلى إدارة QREZA.';
export const UNBLOCK_REVIEW_BUTTON_LABEL = 'تقديم طلب مراجعة الحظر';

const MIN_UNBLOCK_REASON_LENGTH = 10;
const MAX_UNBLOCK_REASON_LENGTH = 1000;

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

interface UnblockReviewSectionProps {
  sessionToken?: string;
  qrToken?: string;
}

function VisitorUnblockReviewSection({
  sessionToken,
  qrToken,
}: UnblockReviewSectionProps) {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<UnblockRequestOutcomeStatus | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const reasonId = useId();
  const isSubmittingRef = useRef(false);

  const handleOpenForm = () => {
    setIsFormOpen(true);
    setValidationError(null);
    setOutcome(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmitting || isSubmittingRef.current) {
      return;
    }

    const trimmed = reason.trim();
    if (trimmed.length < MIN_UNBLOCK_REASON_LENGTH) {
      setValidationError(
        `يرجى كتابة سبب واضح لا يقل عن ${MIN_UNBLOCK_REASON_LENGTH} أحرف.`
      );
      return;
    }
    if (trimmed.length > MAX_UNBLOCK_REASON_LENGTH) {
      setValidationError(
        `يجب ألا يتجاوز النص ${MAX_UNBLOCK_REASON_LENGTH} حرف.`
      );
      return;
    }
    if (!turnstileToken) {
      setOutcome('security_failed');
      return;
    }

    isSubmittingRef.current = true;
    setValidationError(null);
    setIsSubmitting(true);
    setOutcome(null);

    try {
      const visitorKey = getOrCreateVisitorKey();
      const result = await submitCarVisitorUnblockRequest({
        sessionToken,
        token: qrToken,
        visitorKey,
        reason: trimmed,
        turnstileToken,
      });
      setOutcome(result.status);
      if (result.status !== 'submitted') {
        setTurnstileToken(null);
        setTurnstileResetNonce((n) => n + 1);
      }
    } catch {
      setOutcome('server_unavailable');
      setTurnstileToken(null);
      setTurnstileResetNonce((n) => n + 1);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (outcome === 'submitted') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mt-5 rounded-[16px] border border-[rgba(78,159,114,0.4)] bg-[#141414] p-4 text-center"
      >
        <CheckCircle2
          className="mx-auto mb-2.5 h-6 w-6 text-[#4E9F72]"
          aria-hidden="true"
        />
        <p className="text-sm font-bold text-[#F2F0EB]">
          تم استلام طلب مراجعة الحظر بنجاح
        </p>
        <p className="mt-1 text-xs leading-relaxed text-[#9A968F]">
          ستقوم إدارة QREZA بمراجعة طلبك واتخاذ القرار المناسب.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-5 text-right">
      {!isFormOpen ? (
        <button
          type="button"
          onClick={handleOpenForm}
          className="qreza-gold-btn text-[0.95rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
        >
          <span>{UNBLOCK_REVIEW_BUTTON_LABEL}</span>
        </button>
      ) : (
        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4 rounded-[16px] border border-[rgba(212,175,98,0.35)] bg-[#141414] p-4"
        >
          <div>
            <label
              htmlFor={reasonId}
              className="mb-2 block text-[0.84rem] font-bold text-[#E8CD8C]"
            >
              توضيح سبب طلب المراجعة
            </label>
            <textarea
              id={reasonId}
              value={reason}
              maxLength={MAX_UNBLOCK_REASON_LENGTH}
              rows={4}
              disabled={isSubmitting}
              onChange={(e) => {
                setReason(e.target.value);
                if (validationError) {
                  setValidationError(null);
                }
              }}
              placeholder="اشرح باختصار سبب اعتقادك أن الحظر تم عن طريق الخطأ..."
              className="w-full min-h-[104px] rounded-[12px] border border-[rgba(255,255,255,0.08)] bg-[#101010] px-3.5 py-3 text-[0.9rem] leading-relaxed text-[#F2F0EB] placeholder:text-[#6E6A63] focus:border-[#D4AF62] focus:outline-none focus:ring-2 focus:ring-[rgba(212,175,98,0.16)] disabled:opacity-60"
            />
            <div className="mt-1 flex items-center justify-between text-[0.72rem] text-[#6E6A63]">
              <span>الحد الأدنى {MIN_UNBLOCK_REASON_LENGTH} أحرف</span>
              <span className="font-mono tabular-nums">
                {reason.length} / {MAX_UNBLOCK_REASON_LENGTH}
              </span>
            </div>
            {validationError && (
              <p
                role="alert"
                className="mt-2 flex items-center gap-1.5 text-[0.8rem] text-[#C95B5B]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{validationError}</span>
              </p>
            )}
          </div>

          {outcome === 'already_open' && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] p-3 text-[0.82rem] text-[#E8CD8C]"
            >
              <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                لديك بالفعل طلب مراجعة مفتوح قيد الانتظار أو المراجعة لهذا الحظر. يرجى انتظار نتيجة الطلب الحالي.
              </span>
            </div>
          )}

          {outcome === 'limit_reached' && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] p-3 text-[0.82rem] text-[#E8CD8C]"
            >
              <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                لقد وصلت إلى الحد الأقصى لطلبات المراجعة (3 طلبات خلال 30 يومًا). يرجى المحاولة لاحقًا.
              </span>
            </div>
          )}

          {outcome === 'security_failed' && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] p-3 text-[0.82rem] text-[#F2F0EB]"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C95B5B]" aria-hidden="true" />
              <span>
                فشل التحقق الأمني أو لم يكتمل بعد، يرجى إتمام التحقق ثم إعادة المحاولة.
              </span>
            </div>
          )}

          {outcome === 'not_blocked' && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] p-3 text-[0.82rem] text-[#E8CD8C]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>لا يوجد حظر نشط يتطلب تقديم طلب مراجعة حاليًا.</span>
            </div>
          )}

          {(outcome === 'server_unavailable' || outcome === 'invalid_request') && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] p-3 text-[0.82rem] text-[#F2F0EB]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C95B5B]" aria-hidden="true" />
              <span>
                {outcome === 'invalid_request'
                  ? 'يرجى التحقق من البيانات المدخلة ثم المحاولة مرة أخرى.'
                  : 'تعذر إرسال طلب المراجعة حاليًا. يرجى المحاولة مرة أخرى لاحقًا.'}
              </span>
            </div>
          )}

          <div>
            <span className="mb-2 block text-[0.78rem] font-medium text-[#9A968F]">
              التحقق الأمني لمنع الإرسال الآلي
            </span>
            <TurnstileWidget
              resetNonce={turnstileResetNonce}
              onTokenChange={setTurnstileToken}
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting || !turnstileToken}
            className="qreza-gold-btn text-[0.95rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
          >
            <span>{isSubmitting ? 'جاري إرسال الطلب...' : 'إرسال طلب المراجعة'}</span>
            <Send className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        </form>
      )}
    </div>
  );
}

interface ErrorStateProps {
  status: Exclude<VisitorPageStatus, 'loading' | 'valid'>;
  sessionToken?: string;
  qrToken?: string;
  onRetry?: () => void;
  onReturnHome?: () => void;
}

export function CarVisitorErrorState({
  status,
  sessionToken,
  qrToken,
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
          title: 'تم تقييد وصولك إلى هذا الكارت',
          description: BLOCKED_VISITOR_MESSAGE,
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

        {status === 'visitor_blocked' && (
          <VisitorUnblockReviewSection
            sessionToken={sessionToken}
            qrToken={qrToken}
          />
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
