import type {ServiceCode} from '../types/visitor';
import {CarVisitorPage} from './car/CarVisitorPage';

interface ServiceDispatcherProps {
  token: string;
  serviceCode?: ServiceCode;
}

/**
 * Modular entry point for QREZA public visitor QR services.
 * Additional service modules can be registered here in the future
 * while keeping car logic fully isolated.
 */
export function ServiceDispatcher({
  token,
  serviceCode = 'car',
}: ServiceDispatcherProps) {
  switch (serviceCode) {
    case 'car':
    default:
      return <CarVisitorPage key={token} token={token} />;
  }
}
