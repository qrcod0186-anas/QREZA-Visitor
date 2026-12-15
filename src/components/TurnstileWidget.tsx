import {ShieldAlert} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      language?: string;
      theme?: 'light' | 'dark' | 'auto';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

interface TurnstileWidgetProps {
  resetNonce: number;
  onTokenChange: (token: string | null) => void;
}

const TURNSTILE_SCRIPT_ID = 'cf-turnstile-script';

export function TurnstileWidget({resetNonce, onTokenChange}: TurnstileWidgetProps) {
  const siteKey = (import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  onTokenChangeRef.current = onTokenChange;

  const [widgetError, setWidgetError] = useState(false);

  useEffect(() => {
    if (!siteKey) {
      onTokenChangeRef.current(null);
      return;
    }

    let cancelled = false;

    const renderWidget = () => {
      if (cancelled || !containerRef.current || !window.turnstile) {
        return;
      }

      if (widgetIdRef.current) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors
        }
        widgetIdRef.current = null;
      }

      setWidgetError(false);
      onTokenChangeRef.current(null);

      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        language: 'ar',
        theme: 'dark',
        callback: (token: string) => {
          if (!cancelled) {
            setWidgetError(false);
            onTokenChangeRef.current(token);
          }
        },
        'expired-callback': () => {
          if (!cancelled) {
            onTokenChangeRef.current(null);
          }
        },
        'error-callback': () => {
          if (!cancelled) {
            setWidgetError(true);
            onTokenChangeRef.current(null);
          }
        },
      });
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      let script = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
      const handleLoad = () => renderWidget();
      const handleError = () => {
        if (!cancelled) {
          setWidgetError(true);
        }
      };

      if (!script) {
        script = document.createElement('script');
        script.id = TURNSTILE_SCRIPT_ID;
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.referrerPolicy = 'no-referrer';
        document.head.appendChild(script);
      }

      script.addEventListener('load', handleLoad);
      script.addEventListener('error', handleError);

      return () => {
        cancelled = true;
        script?.removeEventListener('load', handleLoad);
        script?.removeEventListener('error', handleError);
        if (widgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
            // Ignore cleanup errors
          }
          widgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  useEffect(() => {
    if (resetNonce > 0 && widgetIdRef.current && window.turnstile) {
      onTokenChangeRef.current(null);
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // Ignore reset errors
      }
    }
  }, [resetNonce]);

  if (!siteKey) {
    return (
      <div className="rounded-[14px] border border-[rgba(212,175,98,0.3)] bg-[#141414] p-3.5 text-xs leading-relaxed text-[#E8CD8C]">
        <div className="flex items-start gap-2.5">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF62]" aria-hidden="true" />
          <span>
            التحقق الأمني عبر Turnstile غير مفعّل في إعدادات النشر الحالية، لذا يتعذر إتمام الإرسال حتى ربط مفتاح التحقق العام.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-[14px] border border-[rgba(255,255,255,0.06)] bg-[#141414] p-3">
      <div ref={containerRef} className="min-h-[65px] overflow-x-auto" />
      {widgetError && (
        <p className="text-xs text-[#C95B5B]">
          تعذر تحميل التحقق الأمني، يُرجى التحقق من الاتصال وإعادة المحاولة.
        </p>
      )}
    </div>
  );
}
