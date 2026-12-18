import type {ServiceCode} from '../types/visitor';
import {CarVisitorPage} from './car/CarVisitorPage';

interface ServiceDispatcherProps {
  token: string;
  serviceCode?: ServiceCode;
  onNavigateHome?: (options?: {expiredNotice?: boolean}) => void;
}

/**
 * Modular entry point for QREZA public visitor QR services.
 * Additional service modules can be registered here in the future
 * while keeping car logic fully isolated.
 */
export function ServiceDispatcher({
  token,
  serviceCode = 'car',
  onNavigateHome,
}: ServiceDispatcherProps) {
  switch (serviceCode) {
    case 'car':
    default:
      return (
        <CarVisitorPage
          key={token}
          token={token}
          onNavigateHome={onNavigateHome}
        />
      );
  }
}
