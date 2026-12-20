import {AlertCircle} from 'lucide-react';
import {useEffect, useState} from 'react';
import type {ServiceCode} from '../../types/visitor';
import {QrSessionLauncher} from '../car/QrSessionLauncher';
import {PersonalCardPage} from '../personal/PersonalCardPage';
import {
  resolveQrService,
  type QrServiceResolutionResult,
} from './qrServiceResolver';

interface QrServiceGateProps {
  token: string;
  onSessionCreated: (sessionToken: string) => void;
  onNavigateHome?: (options?: {expiredNotice?: boolean}) => void;
  onServiceResolved?: (serviceCode: ServiceCode | null) => void;
}

type GateState =
  | {kind: 'loading'}
  | QrServiceResolutionResult;

const ERROR_MESSAGES: Record<
  Exclude<QrServiceResolutionResult['status'], 'resolved'>,
  {title: string; body: string; retryable: boolean}
> = {
  invalid_or_not_found: {
    title: 'الرمز غير صالح أو غير موجود',
    body: 'تعذر العثور على بطاقة مرتبطة بهذا الرمز. يُرجى التأكد من مسح رمز QREZA صحيح.',
    retryable: false,
  },
  inactive_or_suspended: {
    title: 'البطاقة غير مفعّلة',
    body: 'هذه البطاقة غير نشطة حاليًا أو لم يتم تفعيلها بعد أو تم إيقافها مؤقتًا.',
    retryable: false,
  },
  unsupported_service: {
    title: 'الخدمة غير متاحة حاليًا',
    body: 'نوع الخدمة المرتبط بهذه البطاقة غير نشط أو غير مدعوم حاليًا.',
    retryable: false,
  },
  timeout: {
    title: 'انتهت مهلة الاتصال',
    body: 'استغرق التحقق من البطاقة وقتًا أطول من المعتاد. يُرجى المحاولة مرة أخرى.',
    retryable: true,
  },
  server_unavailable: {
    title: 'تعذر الاتصال بالخدمة',
    body: 'حدث تعذر مؤقت أثناء التحقق من نوع البطاقة. لن يتم عرض أي بيانات غير موثقة.',
    retryable: true,
  },
};

/**
 * Resolves the service type (`car` or `personal`) strictly from the server
 * edge function `resolve-qr-service` (via `/api/public/qr/resolve-service`).
 * Never reads URL query parameters and never falls back to a default service.
 */
export function QrServiceGate({
  token,
  onSessionCreated,
  onNavigateHome,
  onServiceResolved,
}: QrServiceGateProps) {
  const [state, setState] = useState<GateState>({kind: 'loading'});
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({kind: 'loading'});
    onServiceResolved?.(null);

    resolveQrService(token, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) {
          return;
        }
        if (result.status === 'resolved') {
          onServiceResolved?.(result.serviceCode);
          setState(result);
        } else {
          onServiceResolved?.(null);
          setState(result);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        onServiceResolved?.(null);
        setState({status: 'server_unavailable'});
      });

    return () => {
      controller.abort();
      onServiceResolved?.(null);
    };
  }, [token, retryNonce, onServiceResolved]);

  if ('kind' in state && state.kind === 'loading') {
    return (
      <div className="py-12 text-center" role="status" aria-live="polite">
        <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-[rgba(212,175,98,0.22)] border-t-[#D4AF62]" />
        <p className="text-[0.92rem] text-[#9A968F]">
          جاري التحقق من البطاقة...
        </p>
      </div>
    );
  }

  if ('status' in state && state.status === 'resolved') {
    if (state.serviceCode === 'car') {
      return (
        <QrSessionLauncher
          key={token}
          token={token}
          onSessionCreated={onSessionCreated}
          onNavigateHome={onNavigateHome}
        />
      );
    }

    if (state.serviceCode === 'personal') {
      return (
        <PersonalCardPage
          key={token}
          token={token}
          onNavigateHome={onNavigateHome}
        />
      );
    }
  }

  const errorStatus: Exclude<QrServiceResolutionResult['status'], 'resolved'> =
    'status' in state && state.status !== 'resolved'
      ? state.status
      : 'server_unavailable';
  const info = ERROR_MESSAGES[errorStatus];

  return (
    <section
      className="my-6 rounded-[20px] border border-[rgba(212,175,98,0.28)] bg-[#1D1D1D] px-6 py-8 text-center shadow-[0_12px_32px_-8px_rgba(0,0,0,0.65)]"
      role="alert"
    >
      <div className="mx-auto mb-4 flex h-[54px] w-[54px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.35)] bg-[rgba(212,175,98,0.1)] text-[#D4AF62]">
        <AlertCircle className="h-6 w-6" aria-hidden="true" />
      </div>
      <h1 className="text-[1.18rem] font-extrabold text-[#F2F0EB]">
        {info.title}
      </h1>
      <p className="mx-auto mt-2 max-w-[340px] text-[0.88rem] leading-relaxed text-[#9A968F]">
        {info.body}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
        {info.retryable && (
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-[rgba(212,175,98,0.12)] px-6 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.2)]"
          >
            إعادة المحاولة
          </button>
        )}
        {onNavigateHome && (
          <button
            type="button"
            onClick={() => onNavigateHome()}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-[rgba(212,175,98,0.55)] bg-transparent px-6 py-2.5 text-[0.88rem] font-bold text-[#E8CD8C] transition-colors hover:bg-[rgba(212,175,98,0.14)]"
          >
            العودة للرئيسية
          </button>
        )}
      </div>
    </section>
  );
}
