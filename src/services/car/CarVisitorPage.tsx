import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Bell,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Lightbulb,
  Lock,
  MessageCircle,
  MessageSquare,
  Phone,
  RefreshCw,
  Send,
  Shield,
  ShieldAlert,
  Slash,
  UserRound,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {TurnstileWidget} from '../../components/TurnstileWidget';
import {
  buildWhatsAppUrl,
  invalidateCarViewSession,
  resolveCarViewSession,
  submitCarVisitorAlert,
} from '../../lib/carServiceApi';
import {collectVisitorDeviceMetadata} from '../../lib/visitorDeviceMetadata';
import {getOrCreateVisitorKey} from '../../lib/visitorIdentity';
import type {
  AlertSubmissionStatus,
  CarAlertOption,
  CarAlertType,
  CarVisitorPublicData,
  VisitorPageStatus,
} from '../../types/visitor';
import {getCarAlertLabel} from './carAlertOptions';
import {CarHeroArtwork} from './CarHeroArtwork';
import {CarVisitorErrorState, CarVisitorLoadingState} from './CarVisitorStates';

interface CarVisitorPageProps {
  sessionToken: string;
  onNavigateHome?: (options?: {expiredNotice?: boolean}) => void;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const OTHER_ALERT_TYPE_KEY = 'other';

const OTHER_QUICK_CHIPS: readonly string[] = [
  'نافذة السيارة مفتوحة',
  'انخفاض هواء أحد الإطارات',
  'أمر عاجل بخصوص الموقف',
];

const MAX_OTHER_DETAILS_LENGTH = 1000;

export function CarVisitorPage({sessionToken, onNavigateHome}: CarVisitorPageProps) {
  const [pageStatus, setPageStatus] = useState<VisitorPageStatus>('loading');
  const [publicData, setPublicData] = useState<CarVisitorPublicData | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  // Alert workflow state — strictly scoped and reset per sessionToken
  const [selectedAlert, setSelectedAlert] = useState<CarAlertType | null>(null);
  const [otherDetails, setOtherDetails] = useState('');
  const [detailsValidationError, setDetailsValidationError] = useState<string | null>(null);
  const [submissionStatus, setSubmissionStatus] = useState<AlertSubmissionStatus>('idle');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);

  const activeRequestIdRef = useRef(0);
  const isSubmittingRef = useRef(false);
  const isExpiredRef = useRef(false);
  const sessionActiveRef = useRef(false);
  const monotonicDeadlineRef = useRef<number | null>(null);
  const wallDeadlineRef = useRef<number | null>(null);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const alertAbortRef = useRef<AbortController | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const detailsFieldId = useId();

  const getRemainingMs = useCallback((): number => {
    const mono = monotonicDeadlineRef.current;
    const wall = wallDeadlineRef.current;
    if (mono === null || wall === null) {
      return 0;
    }
    return Math.min(mono - performance.now(), wall - Date.now());
  }, []);

  const expireSession = useCallback(
    (shouldInvalidateServer = true) => {
      if (isExpiredRef.current) {
        return;
      }
      isExpiredRef.current = true;
      sessionActiveRef.current = false;
      activeRequestIdRef.current += 1;

      resolveAbortRef.current?.abort();
      resolveAbortRef.current = null;
      alertAbortRef.current?.abort();
      alertAbortRef.current = null;

      monotonicDeadlineRef.current = null;
      wallDeadlineRef.current = null;
      isSubmittingRef.current = false;

      setPublicData(null);
      setRemainingSeconds(0);
      setSelectedAlert(null);
      setOtherDetails('');
      setDetailsValidationError(null);
      setTurnstileToken(null);
      setSubmissionStatus('session_expired');
      setPageStatus('session_expired');

      if (shouldInvalidateServer) {
        void invalidateCarViewSession(sessionToken, undefined, true);
      }
    },
    [sessionToken]
  );

  const loadVisitorCard = useCallback(
    (activeSessionToken: string, signal: AbortSignal) => {
      const requestId = ++activeRequestIdRef.current;

      isExpiredRef.current = false;
      sessionActiveRef.current = false;
      monotonicDeadlineRef.current = null;
      wallDeadlineRef.current = null;
      isSubmittingRef.current = false;

      setPageStatus('loading');
      setPublicData(null);
      setRemainingSeconds(null);
      setSelectedAlert(null);
      setOtherDetails('');
      setDetailsValidationError(null);
      setSubmissionStatus('idle');
      setTurnstileToken(null);

      let visitorKey: string | undefined;
      try {
        visitorKey = getOrCreateVisitorKey();
      } catch {
        setPageStatus('server_unavailable');
        return;
      }

      resolveCarViewSession(activeSessionToken, signal, visitorKey)
        .then((result) => {
          if (signal.aborted || activeRequestIdRef.current !== requestId) {
            return;
          }
          if (result.status === 'valid' && result.viewSession) {
            const serverRemainingMs = Math.max(
              0,
              Math.min(120_000, result.viewSession.expiresAt - result.viewSession.serverNow)
            );
            if (serverRemainingMs <= 0) {
              expireSession(false);
              return;
            }
            sessionActiveRef.current = true;
            monotonicDeadlineRef.current = performance.now() + serverRemainingMs;
            wallDeadlineRef.current = Date.now() + serverRemainingMs;
            setRemainingSeconds(Math.ceil(serverRemainingMs / 1000));
            setPublicData(result);
            setPageStatus('valid');
          } else if (result.status === 'session_expired') {
            expireSession(false);
          } else {
            sessionActiveRef.current = false;
            monotonicDeadlineRef.current = null;
            wallDeadlineRef.current = null;
            setPublicData(null);
            setRemainingSeconds(null);
            setPageStatus(result.status);
          }
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          if (activeRequestIdRef.current === requestId) {
            sessionActiveRef.current = false;
            monotonicDeadlineRef.current = null;
            wallDeadlineRef.current = null;
            setPublicData(null);
            setRemainingSeconds(null);
            setPageStatus('server_unavailable');
          }
        });
    },
    [expireSession]
  );

  useEffect(() => {
    const controller = new AbortController();
    resolveAbortRef.current = controller;
    loadVisitorCard(sessionToken, controller.signal);
    return () => {
      controller.abort();
      if (resolveAbortRef.current === controller) {
        resolveAbortRef.current = null;
      }
    };
  }, [sessionToken, reloadNonce, loadVisitorCard]);

  // Enforce 120s monotonic expiry continuously and on tab/window resume
  useEffect(() => {
    if (pageStatus !== 'valid') {
      return;
    }

    const syncDeadline = () => {
      const remainingMs = getRemainingMs();
      if (remainingMs <= 0) {
        expireSession(true);
        return;
      }
      setRemainingSeconds(Math.ceil(remainingMs / 1000));
    };

    syncDeadline();
    const intervalId = window.setInterval(syncDeadline, 500);
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        syncDeadline();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', syncDeadline);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', syncDeadline);
    };
  }, [pageStatus, expireSession, getRemainingMs]);

  // Protect against Back-Forward Cache (bfcache) restoring stale vehicle data
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        return;
      }
      setPublicData(null);
      if (isExpiredRef.current || getRemainingMs() <= 0) {
        expireSession(true);
        return;
      }
      setReloadNonce((n) => n + 1);
    };

    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [expireSession, getRemainingMs]);

  // Clear memory and abort pending requests on unmount (does NOT invalidate session so refresh preserves it)
  useEffect(() => {
    return () => {
      resolveAbortRef.current?.abort();
      alertAbortRef.current?.abort();
      sessionActiveRef.current = false;
      monotonicDeadlineRef.current = null;
      wallDeadlineRef.current = null;
    };
  }, []);

  // Auto-redirect safely to home after expiry notice is displayed
  useEffect(() => {
    if (pageStatus !== 'session_expired' || !onNavigateHome) {
      return;
    }
    const timer = window.setTimeout(() => {
      onNavigateHome({expiredNotice: true});
    }, 3800);
    return () => {
      window.clearTimeout(timer);
    };
  }, [pageStatus, onNavigateHome]);

  if (pageStatus === 'loading') {
    return <CarVisitorLoadingState />;
  }

  if (pageStatus !== 'valid') {
    return (
      <CarVisitorErrorState
        status={pageStatus}
        sessionToken={sessionToken}
        onRetry={() => setReloadNonce((n) => n + 1)}
        onReturnHome={
          onNavigateHome
            ? () => onNavigateHome({expiredNotice: pageStatus === 'session_expired'})
            : undefined
        }
      />
    );
  }

  if (!publicData) {
    return (
      <CarVisitorErrorState
        status="server_unavailable"
        onRetry={() => setReloadNonce((n) => n + 1)}
        onReturnHome={onNavigateHome ? () => onNavigateHome() : undefined}
      />
    );
  }

  const phoneAllowed = Boolean(
    publicData.contact?.phoneAllowed && publicData.contact?.phoneE164
  );
  const phoneE164 = phoneAllowed ? publicData.contact?.phoneE164 ?? null : null;
  const whatsappAllowed = Boolean(
    publicData.contact?.whatsappAllowed && publicData.contact?.whatsappPhoneE164
  );
  const whatsappPhoneE164 = whatsappAllowed
    ? publicData.contact?.whatsappPhoneE164 ?? null
    : null;
  const whatsappUrl = whatsappAllowed ? buildWhatsAppUrl(whatsappPhoneE164) : null;
  const hasAnyDirectContact = Boolean(
    (phoneAllowed && phoneE164) || (whatsappUrl && whatsappPhoneE164)
  );
  const trimmedOtherDetails = otherDetails.trim();
  const hasAnyIdentitySpec = Boolean(
    publicData.ownerDisplayName ||
      publicData.vehicle?.label ||
      publicData.vehicle?.color ||
      publicData.vehicle?.plateHint
  );

  const alertOptions: readonly CarAlertOption[] = publicData.alertTypes ?? [];
  const alertTypesError = Boolean(publicData.alertTypesError);
  const hasOtherOption = alertOptions.some((item) => item.value === OTHER_ALERT_TYPE_KEY);
  const isOtherSelected = selectedAlert === OTHER_ALERT_TYPE_KEY;

  const handleSelectOption = (option: CarAlertOption) => {
    if (isSubmittingRef.current) {
      return;
    }

    if (selectedAlert === option.value) {
      handleCloseComposer();
      return;
    }

    setSelectedAlert(option.value);
    setDetailsValidationError(null);
    setSubmissionStatus('confirming');
    setTurnstileToken(null);
    setTurnstileResetNonce((n) => n + 1);

    setTimeout(() => {
      composerRef.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }, 120);
  };

  const handleCloseComposer = () => {
    if (isSubmittingRef.current) {
      return;
    }
    setSelectedAlert(null);
    setDetailsValidationError(null);
    setSubmissionStatus('idle');
    setTurnstileToken(null);
  };

  const handleSwitchToOther = () => {
    if (isSubmittingRef.current || !hasOtherOption) {
      return;
    }
    setSelectedAlert(OTHER_ALERT_TYPE_KEY);
    setDetailsValidationError(null);
    setSubmissionStatus('confirming');
    setTurnstileToken(null);
    setTurnstileResetNonce((n) => n + 1);
  };

  const handleChipAppend = (chipText: string) => {
    if (isSubmittingRef.current) {
      return;
    }
    setDetailsValidationError(null);
    setOtherDetails((prev) => {
      const current = prev.trim();
      if (!current) {
        return chipText;
      }
      if (current.includes(chipText)) {
        return prev;
      }
      const combined = `${current} — ${chipText}`;
      return combined.slice(0, MAX_OTHER_DETAILS_LENGTH);
    });
  };

  const handleSubmitAlert = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedAlert || isSubmittingRef.current) {
      return;
    }

    if (
      isExpiredRef.current ||
      !sessionActiveRef.current ||
      getRemainingMs() <= 0
    ) {
      expireSession(true);
      return;
    }

    if (!alertOptions.some((option) => option.value === selectedAlert)) {
      setSubmissionStatus('alert_type_not_allowed');
      return;
    }

    if (selectedAlert === OTHER_ALERT_TYPE_KEY) {
      if (trimmedOtherDetails.length === 0) {
        setDetailsValidationError('يرجى كتابة رسالة قصيرة توضح سبب التواصل.');
        return;
      }
      if (trimmedOtherDetails.length > MAX_OTHER_DETAILS_LENGTH) {
        setDetailsValidationError(
          `يجب ألا تتجاوز الرسالة ${MAX_OTHER_DETAILS_LENGTH} حرف.`
        );
        return;
      }
    }

    if (!turnstileToken) {
      setSubmissionStatus('security_failed');
      return;
    }

    const controller = new AbortController();
    alertAbortRef.current?.abort();
    alertAbortRef.current = controller;

    isSubmittingRef.current = true;
    setDetailsValidationError(null);
    setSubmissionStatus('submitting');

    try {
      const visitorKey = getOrCreateVisitorKey();
      const deviceMetadata = await collectVisitorDeviceMetadata();
      if (controller.signal.aborted || isExpiredRef.current) {
        return;
      }
      const outcome = await submitCarVisitorAlert({
        sessionToken,
        visitorKey,
        alertType: selectedAlert,
        details: selectedAlert === OTHER_ALERT_TYPE_KEY ? trimmedOtherDetails : '',
        turnstileToken,
        deviceMetadata,
        signal: controller.signal,
      });

      if (controller.signal.aborted || isExpiredRef.current) {
        return;
      }

      if (outcome.status === 'session_expired') {
        expireSession(false);
        return;
      }

      if (outcome.status === 'blocked_visitor') {
        sessionActiveRef.current = false;
        activeRequestIdRef.current += 1;
        monotonicDeadlineRef.current = null;
        wallDeadlineRef.current = null;
        setPublicData(null);
        setRemainingSeconds(0);
        setSelectedAlert(null);
        setOtherDetails('');
        setDetailsValidationError(null);
        setTurnstileToken(null);
        setSubmissionStatus('blocked_visitor');
        setPageStatus('visitor_blocked');
        void invalidateCarViewSession(sessionToken, undefined, true);
        return;
      }

      setSubmissionStatus(outcome.status);
      if (outcome.status !== 'alert_success') {
        setTurnstileToken(null);
        setTurnstileResetNonce((n) => n + 1);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (!isExpiredRef.current) {
        setSubmissionStatus('security_failed');
        setTurnstileToken(null);
        setTurnstileResetNonce((n) => n + 1);
      }
    } finally {
      if (alertAbortRef.current === controller) {
        alertAbortRef.current = null;
      }
      isSubmittingRef.current = false;
    }
  };

  const handleResetAfterOutcome = () => {
    setSelectedAlert(null);
    setOtherDetails('');
    setDetailsValidationError(null);
    setSubmissionStatus('idle');
    setTurnstileToken(null);
    setTurnstileResetNonce((n) => n + 1);
  };

  const renderOptionIcon = (alertType: CarAlertType) => {
    switch (alertType) {
      case 'blocking_road':
        return <Slash className="h-[21px] w-[21px]" aria-hidden="true" />;
      case 'lights_on':
        return <Lightbulb className="h-[21px] w-[21px]" aria-hidden="true" />;
      case 'doors_open':
      case 'vehicle_damaged':
        return <AlertTriangle className="h-[21px] w-[21px]" aria-hidden="true" />;
      case OTHER_ALERT_TYPE_KEY:
        return <MessageSquare className="h-[21px] w-[21px]" aria-hidden="true" />;
      default:
        return <Bell className="h-[21px] w-[21px]" aria-hidden="true" />;
    }
  };

  return (
    <div>
      {/* 1. WELCOME HERO SECTION */}
      <section className="pt-6 pb-5 text-center" aria-labelledby="welcome-heading">
        <CarHeroArtwork />
        <h1
          id="welcome-heading"
          className="mb-1.5 text-[1.55rem] font-extrabold tracking-[-0.01em] text-[#F2F0EB]"
        >
          مرحباً بك
        </h1>
        <p className="mx-auto max-w-[360px] text-[0.95rem] leading-[1.65] text-[#9A968F]">
          هذه الصفحة تتيح لك التواصل مع صاحب السيارة بسهولة وخصوصية
        </p>
      </section>

      {/* 2. VEHICLE IDENTITY CARD (REAL SERVER DATA ONLY) */}
      <section className="qreza-vehicle-card" aria-label="بيانات المركبة">
        <div className="mb-3.5 flex items-center justify-between gap-2 border-b border-[rgba(255,255,255,0.06)] pb-2.5">
          <span className="inline-flex items-center gap-1.5 text-[0.78rem] font-bold text-[#D4AF62]">
            <Shield className="h-[15px] w-[15px]" aria-hidden="true" />
            <span>بطاقة تعريف المركبة</span>
          </span>
          <span
            className="inline-flex items-center gap-1.5 text-[0.74rem] text-[#9A968F]"
            aria-live="off"
          >
            <Lock className="h-3 w-3 text-[#D4AF62]" aria-hidden="true" />
            <span>جلسة عرض</span>
            {remainingSeconds !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono font-bold tabular-nums text-[#E8CD8C]">
                  {formatCountdown(remainingSeconds)}
                </span>
              </>
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3">
          {publicData.ownerDisplayName && (
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-[0.86rem] text-[#9A968F]">
                <UserRound className="h-[17px] w-[17px] text-[#D4AF62]/85" aria-hidden="true" />
                <span>المالك</span>
              </span>
              <span className="truncate text-[0.92rem] font-bold text-[#F2F0EB]">
                {publicData.ownerDisplayName}
              </span>
            </div>
          )}

          {publicData.vehicle?.label && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[0.86rem] text-[#9A968F]">نوع السيارة</span>
              <span className="text-[0.92rem] font-bold text-[#F2F0EB]">
                {publicData.vehicle.label}
              </span>
            </div>
          )}

          {publicData.vehicle?.color && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[0.86rem] text-[#9A968F]">اللون</span>
              <span className="text-[0.92rem] font-bold text-[#F2F0EB]">
                {publicData.vehicle.color}
              </span>
            </div>
          )}

          {publicData.vehicle?.plateHint && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[0.86rem] text-[#9A968F]">رقم اللوحة</span>
              <span className="inline-flex items-center rounded-lg border border-[rgba(212,175,98,0.35)] bg-[#141414] px-2.5 py-1 text-[0.88rem] font-bold tracking-[0.04em] text-[#E8CD8C]">
                {publicData.vehicle.plateHint}
              </span>
            </div>
          )}

          {!hasAnyIdentitySpec && (
            <p className="text-xs leading-relaxed text-[#9A968F]">
              بطاقة السيارة نشطة ومتاحة لاستقبال التنبيهات الفورية بخصوصية تامة.
            </p>
          )}

          {hasAnyDirectContact ? (
            <div className="mt-1 space-y-3 border-t border-[rgba(255,255,255,0.06)] pt-3">
              {phoneAllowed && phoneE164 && (
                <div>
                  <a
                    href={`tel:${phoneE164}`}
                    dir="ltr"
                    className="qreza-gold-btn text-[0.95rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
                  >
                    <Phone className="h-[18px] w-[18px]" aria-hidden="true" />
                    <span>الاتصال بالمالك</span>
                  </a>
                  <p
                    dir="ltr"
                    className="mt-1.5 text-center font-mono text-xs tabular-nums text-[#9A968F]"
                  >
                    {phoneE164}
                  </p>
                </div>
              )}

              {whatsappUrl && whatsappPhoneE164 && (
                <div>
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    dir="ltr"
                    className="flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-[14px] border border-[rgba(78,159,114,0.48)] bg-[rgba(78,159,114,0.12)] px-4 py-3 text-[0.95rem] font-extrabold text-[#7AD1A0] transition-colors hover:bg-[rgba(78,159,114,0.2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7AD1A0]"
                  >
                    <MessageCircle className="h-[18px] w-[18px]" aria-hidden="true" />
                    <span>التواصل عبر واتساب</span>
                  </a>
                  <p
                    dir="ltr"
                    className="mt-1.5 text-center font-mono text-xs tabular-nums text-[#9A968F]"
                  >
                    {whatsappPhoneE164}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <p className="border-t border-[rgba(255,255,255,0.06)] pt-2.5 text-[0.76rem] text-[#6E6A63]">
              الاتصال المباشر غير مفعّل لهذا الكارت — يمكنك إرسال تنبيه فوري بالأسفل دون كشف هويتك.
            </p>
          )}
        </div>
      </section>

      {/* 3. ALERTS SECTION */}
      <section className="flex-1" aria-labelledby="alerts-heading">
        <div className="mb-4">
          <h2 id="alerts-heading" className="mb-1 text-[1.22rem] font-extrabold text-[#F2F0EB]">
            كيف يمكننا مساعدتك؟
          </h2>
          <p className="text-[0.84rem] text-[#9A968F]">
            اختر سبب التنبيه لإرسال إشعار فوري لصاحب السيارة
          </p>
        </div>

        {/* Success / Blocked terminal states */}
        {submissionStatus === 'alert_success' ? (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 rounded-[20px] border border-[rgba(78,159,114,0.4)] bg-[#1D1D1D] px-5 py-6 text-center"
          >
            <div className="mx-auto mb-3.5 flex h-[54px] w-[54px] items-center justify-center rounded-full border border-[rgba(78,159,114,0.45)] bg-[rgba(78,159,114,0.12)] text-[#4E9F72]">
              <CheckCircle2 className="h-[26px] w-[26px]" aria-hidden="true" />
            </div>
            <h3 className="text-[1.15rem] font-extrabold text-[#F2F0EB]">
              تم إرسال التنبيه بنجاح
            </h3>
            <p className="mt-1.5 text-[0.88rem] leading-relaxed text-[#9A968F]">
              وصل إشعار «{selectedAlert ? getCarAlertLabel(selectedAlert, alertOptions) : 'التنبيه'}» إلى مالك السيارة دون كشف هويتك أو رقم هاتفك.
            </p>
            <button
              type="button"
              onClick={handleResetAfterOutcome}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-transparent px-5 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.14)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
            >
              إرسال تنبيه آخر
            </button>
          </div>
        ) : submissionStatus === 'blocked_visitor' ? (
          <div
            role="alert"
            className="mt-4 rounded-[20px] border border-[rgba(201,91,91,0.4)] bg-[#1D1D1D] px-5 py-6 text-center"
          >
            <div className="mx-auto mb-3.5 flex h-[54px] w-[54px] items-center justify-center rounded-full border border-[rgba(201,91,91,0.45)] bg-[rgba(201,91,91,0.12)] text-[#C95B5B]">
              <Ban className="h-[26px] w-[26px]" aria-hidden="true" />
            </div>
            <h3 className="text-[1.15rem] font-extrabold text-[#F2F0EB]">
              تعذر إرسال التنبيه
            </h3>
            <p className="mt-1.5 text-[0.88rem] leading-relaxed text-[#9A968F]">
              تم تقييد إرسال التنبيهات من هذا المتصفح أو الشبكة مؤقتًا وفق ضوابط الحماية.
            </p>
          </div>
        ) : (
          <>
            {/* Dynamic Alert Option Cards from Server */}
            {alertTypesError ? (
              <div
                role="alert"
                className="rounded-[20px] border border-[rgba(201,91,91,0.35)] bg-[#1D1D1D] px-5 py-6 text-center"
              >
                <AlertCircle
                  className="mx-auto mb-3 h-7 w-7 text-[#C95B5B]"
                  aria-hidden="true"
                />
                <p className="text-[0.94rem] font-bold text-[#F2F0EB]">
                  تعذر جلب أنواع التنبيه المتاحة لهذه البطاقة حاليًا
                </p>
                <p className="mt-1.5 text-[0.82rem] leading-relaxed text-[#9A968F]">
                  يُرجى التحقق من الاتصال وإعادة المحاولة لعرض الخيارات المسموح بها.
                </p>
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="mt-4 inline-flex min-h-[42px] items-center justify-center gap-2 rounded-full border border-[rgba(212,175,98,0.55)] bg-transparent px-5 py-2 text-[0.85rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.14)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>إعادة المحاولة</span>
                </button>
              </div>
            ) : alertOptions.length === 0 ? (
              <div
                role="status"
                className="rounded-[20px] border border-[rgba(212,175,98,0.28)] bg-[#1D1D1D] px-5 py-6 text-center"
              >
                <Bell
                  className="mx-auto mb-3 h-7 w-7 text-[#D4AF62]"
                  aria-hidden="true"
                />
                <p className="text-[0.94rem] font-bold text-[#F2F0EB]">
                  لا توجد أنواع تنبيه متاحة لهذه البطاقة حاليًا
                </p>
                <p className="mt-1.5 text-[0.82rem] leading-relaxed text-[#9A968F]">
                  لم يُتح مالك البطاقة أي نوع تنبيه في الوقت الحالي.
                </p>
              </div>
            ) : (
              <div
                className="grid grid-cols-1 gap-[11px]"
                role="radiogroup"
                aria-label="خيارات التنبيه"
              >
                {alertOptions.map((option) => {
                  const isSelected = selectedAlert === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      disabled={submissionStatus === 'submitting'}
                      onClick={() => handleSelectOption(option)}
                      className={`qreza-alert-btn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62] disabled:cursor-not-allowed disabled:opacity-60 ${
                        isSelected ? 'is-selected' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3.5">
                        <div
                          className={`flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border transition-colors ${
                            isSelected
                              ? 'border-[#E8CD8C] bg-[#D4AF62] text-[#101010]'
                              : 'border-[rgba(212,175,98,0.18)] bg-[rgba(212,175,98,0.08)] text-[#D4AF62]'
                          }`}
                        >
                          {renderOptionIcon(option.value)}
                        </div>
                        <div className="flex flex-col">
                          <span className="text-[0.98rem] font-bold leading-snug text-[#F2F0EB]">
                            {option.label}
                          </span>
                          {option.helper && (
                            <span className="mt-0.5 text-[0.78rem] text-[#9A968F]">
                              {option.helper}
                            </span>
                          )}
                        </div>
                      </div>
                      <ChevronLeft
                        className={`h-[18px] w-[18px] shrink-0 transition-transform ${
                          isSelected
                            ? '-rotate-90 text-[#D4AF62]'
                            : 'text-[#6E6A63]'
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </div>
            )}

            {/* Interactive Alert Composer Drawer */}
            {!alertTypesError && selectedAlert && (
              <div ref={composerRef} className="mt-[18px]">
                <form
                  onSubmit={handleSubmitAlert}
                  noValidate
                  className="rounded-[20px] border border-[rgba(212,175,98,0.55)] bg-[#1D1D1D] px-[18px] py-5 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.65),0_0_40px_-10px_rgba(212,175,98,0.18)]"
                >
                  <div className="mb-3.5 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[0.84rem] font-bold text-[#E8CD8C]">
                      نوع التنبيه: {getCarAlertLabel(selectedAlert, alertOptions)}
                    </span>
                    <button
                      type="button"
                      disabled={submissionStatus === 'submitting'}
                      onClick={handleCloseComposer}
                      aria-label="إغلاق النموذج"
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.05)] text-[#9A968F] transition-colors hover:border-[rgba(212,175,98,0.22)] hover:text-[#F2F0EB] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62] disabled:opacity-50"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Custom details field & quick chips strictly when "other" is selected */}
                  {isOtherSelected ? (
                    <>
                      <div className="mb-3.5">
                        <span className="mb-2 block text-[0.82rem] font-semibold text-[#9A968F]">
                          عبارات سريعة (اختياري)
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {OTHER_QUICK_CHIPS.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              disabled={submissionStatus === 'submitting'}
                              onClick={() => handleChipAppend(chip)}
                              className="min-h-[36px] rounded-full border border-[rgba(255,255,255,0.06)] bg-[#141414] px-3 py-1.5 text-[0.78rem] text-[#9A968F] transition-colors hover:border-[rgba(212,175,98,0.22)] hover:text-[#F2F0EB] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="mb-4">
                        <label
                          htmlFor={detailsFieldId}
                          className="mb-2 block text-[0.82rem] font-semibold text-[#9A968F]"
                        >
                          رسالتك لصاحب السيارة
                        </label>
                        <textarea
                          id={detailsFieldId}
                          value={otherDetails}
                          maxLength={MAX_OTHER_DETAILS_LENGTH}
                          rows={4}
                          disabled={submissionStatus === 'submitting'}
                          onChange={(e) => {
                            setOtherDetails(e.target.value);
                            if (detailsValidationError) {
                              setDetailsValidationError(null);
                            }
                          }}
                          placeholder="اكتب رسالتك الواضحة لصاحب السيارة هنا..."
                          className="w-full min-h-[96px] rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] px-3.5 py-3 text-[0.92rem] leading-relaxed text-[#F2F0EB] placeholder:text-[#6E6A63] focus:border-[#D4AF62] focus:outline-none focus:ring-2 focus:ring-[rgba(212,175,98,0.16)] disabled:opacity-60"
                        />
                        <div className="mt-1.5 flex items-center justify-between text-[0.74rem] text-[#6E6A63]">
                          <span>يصل التنبيه بخصوصية تامة دون كشف بياناتك</span>
                          <span className="font-mono tabular-nums" aria-live="polite">
                            {otherDetails.length} / {MAX_OTHER_DETAILS_LENGTH}
                          </span>
                        </div>
                        {detailsValidationError && (
                          <p
                            role="alert"
                            className="mt-2 flex items-center gap-1.5 text-[0.8rem] text-[#C95B5B]"
                          >
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{detailsValidationError}</span>
                          </p>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="mb-4 rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] p-3.5 text-[0.8rem] leading-relaxed text-[#9A968F]">
                      <p>سيُرسل هذا التنبيه مباشرةً إلى صاحب السيارة دون كشف هويتك.</p>
                      {hasOtherOption && (
                        <button
                          type="button"
                          disabled={submissionStatus === 'submitting'}
                          onClick={handleSwitchToOther}
                          className="mt-1.5 inline-flex min-h-[36px] items-center text-[0.78rem] font-bold text-[#D4AF62] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
                        >
                          أو كتابة رسالة مخصصة
                        </button>
                      )}
                    </div>
                  )}

                  {/* Real submission error banners */}
                  {submissionStatus === 'rate_limited' && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] p-3 text-[0.82rem] text-[#E8CD8C]"
                    >
                      <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>
                        تم تجاوز الحد المسموح للإرسال حاليًا، يُرجى الانتظار قليلًا ثم المحاولة مجددًا.
                      </span>
                    </div>
                  )}

                  {submissionStatus === 'duplicate_cooldown' && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] p-3 text-[0.82rem] text-[#E8CD8C]"
                    >
                      <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>
                        تم إرسال تنبيه مماثل لهذه السيارة مؤخرًا، يُرجى الانتظار قبل إرسال التنبيه نفسه مرة أخرى.
                      </span>
                    </div>
                  )}

                  {submissionStatus === 'security_failed' && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] p-3 text-[0.82rem] text-[#F2F0EB]"
                    >
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C95B5B]" aria-hidden="true" />
                      <span>
                        فشل التحقق الأمني أو انتهت صلاحيته، يُرجى إكمال التحقق ثم إعادة الإرسال.
                      </span>
                    </div>
                  )}

                  {(submissionStatus === 'alert_type_inactive' ||
                    submissionStatus === 'alert_type_not_allowed') && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] p-3 text-[0.82rem] text-[#E8CD8C]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="flex-1">
                        <p>
                          {submissionStatus === 'alert_type_inactive'
                            ? 'نوع التنبيه المختار غير نشط حاليًا، يُرجى تحديث القائمة واختيار نوع آخر.'
                            : 'نوع التنبيه المختار غير مسموح به لهذه البطاقة حاليًا، يُرجى اختيار نوع آخر متاح.'}
                        </p>
                        <button
                          type="button"
                          onClick={() => setReloadNonce((n) => n + 1)}
                          className="mt-1.5 inline-flex items-center gap-1 text-[0.78rem] font-bold text-[#E8CD8C] underline underline-offset-4"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>تحديث قائمة التنبيهات</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {submissionStatus === 'alert_types_unavailable' && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] p-3 text-[0.82rem] text-[#F2F0EB]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C95B5B]" aria-hidden="true" />
                      <span>
                        تعذر التحقق من أنواع التنبيه المتاحة حاليًا، يُرجى المحاولة مرة أخرى لاحقًا.
                      </span>
                    </div>
                  )}

                  {submissionStatus === 'invalid_details' && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] p-3 text-[0.82rem] text-[#F2F0EB]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C95B5B]" aria-hidden="true" />
                      <span>
                        يرجى كتابة رسالة صالحة لا تتجاوز {MAX_OTHER_DETAILS_LENGTH} حرف.
                      </span>
                    </div>
                  )}

                  {submissionStatus === 'submit_error' && (
                    <div
                      role="alert"
                      className="mb-4 flex items-start gap-2 rounded-xl border border-[rgba(201,91,91,0.35)] bg-[rgba(201,91,91,0.12)] p-3 text-[0.82rem] text-[#F2F0EB]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C95B5B]" aria-hidden="true" />
                      <span>
                        تعذر إرسال التنبيه إلى الخادم حاليًا، يُرجى المحاولة مرة أخرى لاحقًا.
                      </span>
                    </div>
                  )}

                  {/* Real Cloudflare Turnstile Widget */}
                  <div className="mb-4">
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
                    disabled={submissionStatus === 'submitting' || !turnstileToken}
                    className="qreza-gold-btn text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8CD8C]"
                  >
                    <span>
                      {submissionStatus === 'submitting'
                        ? 'جاري إرسال التنبيه...'
                        : 'إرسال التنبيه'}
                    </span>
                    <Send className="h-[19px] w-[19px]" aria-hidden="true" />
                  </button>
                </form>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
