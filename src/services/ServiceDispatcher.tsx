import type {ServiceCode} from '../types/visitor';
import {CarVisitorPage} from './car/CarVisitorPage';
import {QrSessionLauncher} from './car/QrSessionLauncher';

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
 * Handles printed QR launch (/q/:token) -> temporary view session (/v/:sessionToken).
 */
export function ServiceDispatcher(props: ServiceDispatcherProps) {
  const serviceCode = props.serviceCode ?? 'car';

  switch (serviceCode) {
    case 'car':
    default:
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
}
