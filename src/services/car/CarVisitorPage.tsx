import {
  AlertCircle,
  Ban,
  BellRing,
  CarFront,
  CheckCircle2,
  Clock,
  LockKeyhole,
  Phone,
  Send,
  ShieldAlert,
  UserRound,
} from 'lucide-react';
import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {TurnstileWidget} from '../../components/TurnstileWidget';
import {resolveCarVisitorPage, submitCarVisitorAlert} from '../../lib/carServiceApi';
import type {
  AlertSubmissionStatus,
  CarAlertType,
  CarVisitorPublicData,
  VisitorPageStatus,
} from '../../types/visitor';
import {CAR_ALERT_OPTIONS, getCarAlertLabel} from './carAlertOptions';
import {CarVisitorErrorState, CarVisitorLoadingState} from './CarVisitorStates';

interface CarVisitorPageProps {
  token: string;
}

const MAX_OTHER_DETAILS_LENGTH = 1000;

export function CarVisitorPage({token}: CarVisitorPageProps) {
  const [pageStatus, setPageStatus] = useState<VisitorPageStatus>('loading');
  const [publicData, setPublicData] = useState<CarVisitorPublicData | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Alert workflow state — strictly scoped and reset per token
  const [selectedAlert, setSelectedAlert] = useState<CarAlertType | null>(null);
  const [otherDetails, setOtherDetails] = useState('');
  const [detailsValidationError, setDetailsValidationError] = useState<string | null>(null);
  const [submissionStatus, setSubmissionStatus] = useState<AlertSubmissionStatus>('idle');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);

  const activeRequestIdRef = useRef(0);
  const isSubmittingRef = useRef(false);
  const detailsFieldId = useId();

  const loadVisitorCard = useCallback(
    (activeToken: string, signal: AbortSignal) => {
      const requestId = ++activeRequestIdRef.current;

      setPageStatus('loading');
      setPublicData(null);
      setSelectedAlert(null);
      setOtherDetails('');
      setDetailsValidationError(null);
      setSubmissionStatus('idle');
      setTurnstileToken(null);
      isSubmittingRef.current = false;

      resolveCarVisitorPage(activeToken, signal)
        .then((result) => {
          if (signal.aborted || activeRequestIdRef.current !== requestId) {
            return;
          }
          if (result.status === 'valid') {
            setPublicData(result);
            setPageStatus('valid');
          } else {
            setPublicData(null);
            setPageStatus(result.status);
          }
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          if (activeRequestIdRef.current === requestId) {
            setPublicData(null);
            setPageStatus('server_unavailable');
          }
        });
    },
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    loadVisitorCard(token, controller.signal);
    return () => {
      controller.abort();
    };
  }, [token, reloadNonce, loadVisitorCard]);

  if (pageStatus === 'loading') {
    return <CarVisitorLoadingState />;
  }

  if (pageStatus !== 'valid') {
    return (
      <CarVisitorErrorState
        status={pageStatus}
        onRetry={() => setReloadNonce((n) => n + 1)}
      />
    );
  }

  if (!publicData) {
    return (
      <CarVisitorErrorState
        status="server_unavailable"
        onRetry={() => setReloadNonce((n) => n + 1)}
      />
    );
  }

  const phoneAllowed = Boolean(
    publicData.contact?.phoneAllowed && publicData.contact?.phoneE164
  );
  const phoneE164 = phoneAllowed ? publicData.contact?.phoneE164 ?? null : null;
  const trimmedOtherDetails = otherDetails.trim();

  const handleSelectAlert = (alertType: CarAlertType) => {
    if (isSubmittingRef.current) {
      return;
    }
    setSelectedAlert(alertType);
    setDetailsValidationError(null);
    if (submissionStatus !== 'idle') {
      setSubmissionStatus('idle');
      setTurnstileToken(null);
    }
  };

  const handleProceedToConfirm = () => {
    if (!selectedAlert || isSubmittingRef.current) {
      return;
    }
    if (selectedAlert === 'other') {
      if (trimmedOtherDetails.length === 0) {
        setDetailsValidationError('يُرجى كتابة تفاصيل التنبيه قبل المتابعة.');
        return;
      }
      if (trimmedOtherDetails.length > MAX_OTHER_DETAILS_LENGTH) {
        setDetailsValidationError(
          `يجب ألا تتجاوز التفاصيل ${MAX_OTHER_DETAILS_LENGTH} حرف.`
        );
        return;
      }
    }
    setDetailsValidationError(null);
    setTurnstileToken(null);
    setSubmissionStatus('confirming');
  };

  const handleCancelConfirmation = () => {
    if (isSubmittingRef.current) {
      return;
    }
    setSubmissionStatus('idle');
    setTurnstileToken(null);
  };

  const handleSubmitAlert = async () => {
    if (!selectedAlert || isSubmittingRef.current) {
      return;
    }

    if (selectedAlert === 'other' && trimmedOtherDetails.length === 0) {
      setDetailsValidationError('يُرجى كتابة تفاصيل التنبيه قبل الإرسال.');
      setSubmissionStatus('idle');
      return;
    }

    if (!turnstileToken) {
      setSubmissionStatus('security_failed');
      return;
    }

    isSubmittingRef.current = true;
    setSubmissionStatus('submitting');

    try {
      const outcome = await submitCarVisitorAlert({
        token,
        alertType: selectedAlert,
        details: selectedAlert === 'other' ? trimmedOtherDetails : '',
        turnstileToken,
      });

      setSubmissionStatus(outcome);
      if (outcome !== 'alert_success') {
        setTurnstileToken(null);
        setTurnstileResetNonce((n) => n + 1);
      }
    } finally {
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

  const vehicleParts = [
    publicData.vehicle?.label,
    publicData.vehicle?.color,
    publicData.vehicle?.plateHint,
  ].filter((part): part is string => Boolean(part && part.trim().length > 0));

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-10">
      <div className="mb-6 space-y-2 sm:mb-8">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
          <span>منصة QREZA</span>
          <span aria-hidden="true">·</span>
          <span>خدمة التواصل مع السيارة</span>
        </div>
        <h1 className="font-display text-balance text-2xl font-bold leading-snug text-slate-900 sm:text-3xl">
          مرحبًا، هذه صفحة التواصل الخاصة بالسيارة
        </h1>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Contact & Owner Identity Card */}
        <section
          aria-labelledby="owner-contact-heading"
          className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-5"
        >
          <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-800">
              <CarFront className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="owner-contact-heading"
                className="font-display text-base font-bold text-slate-900 sm:text-lg"
              >
                بيانات التواصل
              </h2>
              <p className="text-xs text-slate-500">
                تواصل مباشر مع مالك المركبة عند الحاجة
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            {publicData.ownerDisplayName && (
              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3.5">
                <UserRound
                  className="h-5 w-5 shrink-0 text-slate-600"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="text-xs text-slate-500">اسم المالك</div>
                  <div className="truncate text-sm font-semibold text-slate-900 sm:text-base">
                    {publicData.ownerDisplayName}
                  </div>
                </div>
              </div>
            )}

            {vehicleParts.length > 0 && (
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-xs text-slate-500">بيانات المركبة</div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-slate-800">
                  {vehicleParts.map((part, idx) => (
                    <span key={`${part}-${idx}`} className="inline-flex items-center gap-2">
                      {idx > 0 && (
                        <span className="text-slate-400" aria-hidden="true">
                          ·
                        </span>
                      )}
                      <span>{part}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {phoneAllowed && phoneE164 ? (
              <div className="space-y-2.5 pt-1">
                <div className="text-xs text-slate-500">
                  أتاح المالك رقم الهاتف للتواصل المباشر
                </div>
                <a
                  href={`tel:${phoneE164}`}
                  dir="ltr"
                  className="inline-flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-xl bg-[#0D7A5F] px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-[#0A624C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F]"
                >
                  <Phone className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>الاتصال بالمالك</span>
                </a>
                <p
                  dir="ltr"
                  className="text-center font-mono text-xs tabular-nums text-slate-500"
                >
                  {phoneE164}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-sm leading-relaxed text-slate-600">
                الاتصال الهاتفي المباشر غير متاح لهذا الكارت حاليًا. يمكنك إرسال تنبيه فوري للمالك من القسم المجاور.
              </div>
            )}

            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3.5">
              <div className="flex items-start gap-2.5">
                <LockKeyhole
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#0D7A5F]"
                  aria-hidden="true"
                />
                <p className="text-xs leading-relaxed text-slate-700 sm:text-sm">
                  إرسال التنبيه لا يكشف هويتك أو رقم هاتفك لمالك السيارة.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Car Alerts Card */}
        <section
          aria-labelledby="car-alerts-heading"
          className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 lg:col-span-7"
        >
          <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-[#0D7A5F]">
              <BellRing className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="car-alerts-heading"
                className="font-display text-base font-bold text-slate-900 sm:text-lg"
              >
                إرسال تنبيه لمالك السيارة
              </h2>
              <p className="text-xs text-slate-500">
                اختر نوع التنبيه المناسب ليصل إشعار فوري إلى المالك
              </p>
            </div>
          </div>

          {/* Terminal submission outcomes */}
          {submissionStatus === 'alert_success' ? (
            <div
              role="status"
              aria-live="polite"
              className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-6 text-center"
            >
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-100 text-[#0D7A5F]">
                <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
              </div>
              <h3 className="font-display text-lg font-bold text-slate-900">
                تم إرسال التنبيه بنجاح
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                وصل إشعار «{selectedAlert ? getCarAlertLabel(selectedAlert) : 'التنبيه'}» إلى مالك السيارة دون كشف هويتك.
              </p>
              <button
                type="button"
                onClick={handleResetAfterOutcome}
                className="mt-5 inline-flex min-h-[48px] items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
              >
                إرسال تنبيه آخر
              </button>
            </div>
          ) : submissionStatus === 'blocked_visitor' ? (
            <div
              role="alert"
              className="mt-6 rounded-2xl border border-red-200 bg-red-50/60 p-6 text-center"
            >
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-red-100 text-red-700">
                <Ban className="h-6 w-6" aria-hidden="true" />
              </div>
              <h3 className="font-display text-lg font-bold text-slate-900">
                تعذر إرسال التنبيه
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                تم تقييد إرسال التنبيهات من هذا المتصفح أو الشبكة مؤقتًا وفق ضوابط الحماية.
              </p>
            </div>
          ) : (
            <div className="mt-5 space-y-5">
              {/* Alert Options */}
              <div
                role="radiogroup"
                aria-label="خيارات تنبيه السيارة"
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              >
                {CAR_ALERT_OPTIONS.map((option) => {
                  const isSelected = selectedAlert === option.value;
                  const isOther = option.value === 'other';

                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      disabled={submissionStatus === 'submitting'}
                      onClick={() => handleSelectAlert(option.value)}
                      className={`flex min-h-[58px] w-full flex-col items-start justify-center rounded-xl border px-4 py-3 text-right transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F] disabled:cursor-not-allowed disabled:opacity-60 ${
                        isOther ? 'sm:col-span-2' : ''
                      } ${
                        isSelected
                          ? 'border-[#0D7A5F] bg-emerald-50/70 text-slate-900'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50/80'
                      }`}
                    >
                      <span className="text-sm font-semibold sm:text-base">
                        {option.label}
                      </span>
                      <span className="mt-0.5 text-xs text-slate-500">
                        {option.helper}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Custom details field when "other" is selected */}
              {selectedAlert === 'other' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={detailsFieldId}
                      className="text-sm font-semibold text-slate-900"
                    >
                      تفاصيل التنبيه
                    </label>
                    <span
                      className="font-mono text-xs tabular-nums text-slate-500"
                      aria-live="polite"
                    >
                      {otherDetails.length} / {MAX_OTHER_DETAILS_LENGTH}
                    </span>
                  </div>
                  <textarea
                    id={detailsFieldId}
                    value={otherDetails}
                    maxLength={MAX_OTHER_DETAILS_LENGTH}
                    rows={4}
                    disabled={
                      submissionStatus === 'confirming' ||
                      submissionStatus === 'submitting'
                    }
                    onChange={(e) => {
                      setOtherDetails(e.target.value);
                      if (detailsValidationError) {
                        setDetailsValidationError(null);
                      }
                    }}
                    placeholder="اكتب الرسالة التي تود إيصالها لمالك السيارة باختصار ووضوح..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-[#0D7A5F] focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]/20 disabled:bg-slate-50 disabled:text-slate-600"
                  />
                  {detailsValidationError && (
                    <p role="alert" className="text-xs font-medium text-red-700">
                      {detailsValidationError}
                    </p>
                  )}
                </div>
              )}

              {/* Step 1 CTA: Proceed to confirmation */}
              {selectedAlert && submissionStatus === 'idle' && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleProceedToConfirm}
                    className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
                  >
                    <span>مراجعة وإرسال التنبيه</span>
                  </button>
                </div>
              )}

              {/* Step 2: Brief Confirmation + Cloudflare Turnstile (loaded ONLY here) + Submit */}
              {(submissionStatus === 'confirming' ||
                submissionStatus === 'submitting' ||
                submissionStatus === 'rate_limited' ||
                submissionStatus === 'security_failed' ||
                submissionStatus === 'submit_error') &&
                selectedAlert && (
                  <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-slate-500">
                        تأكيد نوع التنبيه قبل الإرسال
                      </div>
                      <div className="text-base font-bold text-slate-900">
                        {getCarAlertLabel(selectedAlert)}
                      </div>
                      {selectedAlert === 'other' && trimmedOtherDetails && (
                        <p className="rounded-xl border border-slate-200 bg-white p-3 text-sm leading-relaxed text-slate-700 break-words">
                          {trimmedOtherDetails}
                        </p>
                      )}
                    </div>

                    {/* Feedback banner for non-terminal submission errors */}
                    {submissionStatus === 'rate_limited' && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
                      >
                        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                        <span>
                          تم تجاوز الحد المسموح للإرسال حاليًا، يُرجى الانتظار قليلًا ثم المحاولة مجددًا.
                        </span>
                      </div>
                    )}

                    {submissionStatus === 'security_failed' && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-900"
                      >
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                        <span>
                          فشل التحقق الأمني أو انتهت صلاحيته، يُرجى إكمال التحقق ثم إعادة الإرسال.
                        </span>
                      </div>
                    )}

                    {submissionStatus === 'submit_error' && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-900"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                        <span>
                          تعذر إرسال التنبيه إلى الخادم حاليًا، يُرجى المحاولة مرة أخرى لاحقًا.
                        </span>
                      </div>
                    )}

                    {/* Cloudflare Turnstile widget rendered strictly at submit step */}
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-slate-600">
                        التحقق الأمني لمنع الإرسال الآلي
                      </div>
                      <TurnstileWidget
                        resetNonce={turnstileResetNonce}
                        onTokenChange={setTurnstileToken}
                      />
                    </div>

                    <div className="flex flex-col gap-2.5 sm:flex-row">
                      <button
                        type="button"
                        disabled={
                          submissionStatus === 'submitting' || !turnstileToken
                        }
                        onClick={handleSubmitAlert}
                        className="inline-flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#0D7A5F] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#0A624C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                      >
                        <Send className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {submissionStatus === 'submitting'
                            ? 'جاري إرسال التنبيه...'
                            : 'تأكيد وإرسال التنبيه'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={submissionStatus === 'submitting'}
                        onClick={handleCancelConfirmation}
                        className="inline-flex min-h-[50px] items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        تعديل الاختيار
                      </button>
                    </div>
                  </div>
                )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
