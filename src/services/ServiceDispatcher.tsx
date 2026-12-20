import {VisitorNotFoundPage} from '../components/VisitorHomePage';
import type {ServiceCode} from '../types/visitor';
import {CarVisitorPage} from './car/CarVisitorPage';
import {QrSessionLauncher} from './car/QrSessionLauncher';
import {PersonalCardPage} from './personal/PersonalCardPage';

type ServiceDispatcherProps =
  | {
      mode: 'qr';
      token: string;
      serviceCode?: ServiceCode;
      onSessionCreated: (sessionToken: string) => void;
      onNavigateHome?: (options?: {expiredNotice?: boolean}) => void;
    }
  | {
      mode: 'view_session';
      sessionToken: string;
      serviceCode?: ServiceCode;
      onNavigateHome?: (options?: {expiredNotice?: boolean}) => void;
    };

/**
 * Modular entry point for QREZA public visitor services.
 * Service routing must only come from a server/database-verified serviceCode,
 * never from URL query parameters.
 */
export function ServiceDispatcher(props: ServiceDispatcherProps) {
  if (props.serviceCode === 'personal') {
    if (props.mode === 'qr') {
      return (
        <PersonalCardPage
          key={props.token}
          token={props.token}
          onNavigateHome={props.onNavigateHome}
        />
      );
    }

    // Personal cards never share car_view_sessions; fail closed if misrouted.
    return (
      <PersonalCardPage
        key={props.sessionToken}
        token=""
        initialStatus="invalid_or_not_found"
        onNavigateHome={props.onNavigateHome}
      />
    );
  }

  if (props.serviceCode !== undefined && props.serviceCode !== 'car') {
    return (
      <VisitorNotFoundPage
        onReturnHome={() => props.onNavigateHome?.()}
      />
    );
  }

  // Unresolved QR routes enter the existing server-backed car launcher, which
  // strictly verifies services.service_code = 'car' on the server.
  if (props.mode === 'qr') {
    return (
      <QrSessionLauncher
        key={props.token}
        token={props.token}
        onSessionCreated={props.onSessionCreated}
        onNavigateHome={props.onNavigateHome}
      />
    );
  }

  return (
    <CarVisitorPage
      key={props.sessionToken}
      sessionToken={props.sessionToken}
      onNavigateHome={props.onNavigateHome}
    />
  );
}
