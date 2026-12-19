import {useEffect, useState} from 'react';
import {createCarViewSession} from '../../lib/carServiceApi';
import {getOrCreateVisitorKey} from '../../lib/visitorIdentity';
import type {VisitorPageStatus} from '../../types/visitor';
import {CarVisitorErrorState, CarVisitorLoadingState} from './CarVisitorStates';

interface QrSessionLauncherProps {
  token: string;
  onSessionCreated: (sessionToken: string) => void;
  onNavigateHome?: (options?: {expiredNotice?: boolean}) => void;
}

export function QrSessionLauncher({
  token,
  onSessionCreated,
  onNavigateHome,
}: QrSessionLauncherProps) {
  const [errorStatus, setErrorStatus] = useState<Exclude<
    VisitorPageStatus,
    'loading' | 'valid'
  > | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setErrorStatus(null);

    let visitorKey: string | undefined;
    try {
      visitorKey = getOrCreateVisitorKey();
    } catch {
      setErrorStatus('server_unavailable');
      return;
    }

    createCarViewSession(token, controller.signal, visitorKey)
      .then((result) => {
        if (controller.signal.aborted) {
          return;
        }
        if (result.status === 'session_created') {
          onSessionCreated(result.sessionToken);
        } else {
          setErrorStatus(result.status);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setErrorStatus('server_unavailable');
      });

    return () => {
      controller.abort();
    };
  }, [token, retryNonce, onSessionCreated]);

  if (errorStatus) {
    return (
      <CarVisitorErrorState
        status={errorStatus}
        qrToken={token}
        onRetry={() => setRetryNonce((n) => n + 1)}
        onReturnHome={onNavigateHome ? () => onNavigateHome() : undefined}
      />
    );
  }

  return <CarVisitorLoadingState />;
}
