import type {VisitorRouteMatch} from '../types/visitor';

export function matchVisitorRoute(pathname: string): VisitorRouteMatch {
  const normalized = pathname.replace(/\/+$/, '') || '/';

  if (normalized === '/') {
    return {kind: 'home'};
  }

  const qrMatch = /^\/q\/([^/]+)$/.exec(normalized);
  if (qrMatch && qrMatch[1]) {
    try {
      const decoded = decodeURIComponent(qrMatch[1]).trim();
      if (decoded.length > 0) {
        return {kind: 'qr', token: decoded};
      }
    } catch {
      return {kind: 'not_found'};
    }
  }

  const viewMatch = /^\/v\/([^/]+)$/.exec(normalized);
  if (viewMatch && viewMatch[1]) {
    try {
      const decoded = decodeURIComponent(viewMatch[1]).trim();
      if (decoded.length > 0) {
        return {kind: 'view_session', sessionToken: decoded};
      }
    } catch {
      return {kind: 'not_found'};
    }
  }

  return {kind: 'not_found'};
}
