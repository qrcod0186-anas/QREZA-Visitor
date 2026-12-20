import {useCallback, useEffect, useState} from 'react';
import {VisitorHeader} from './components/VisitorHeader';
import {VisitorHomePage, VisitorNotFoundPage} from './components/VisitorHomePage';
import {matchVisitorRoute} from './lib/routeMatcher';
import {ServiceDispatcher} from './services/ServiceDispatcher';
import type {ServiceCode} from './types/visitor';

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const [resolvedService, setResolvedService] = useState<ServiceCode | null>(null);

  useEffect(() => {
    const handlePopState = () => {
      setResolvedService(null);
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigateHome = useCallback((options?: {expiredNotice?: boolean}) => {
    try {
      window.history.replaceState(null, '', '/');
    } catch {
      // Ignore history restriction errors
    }
    setExpiredNotice(Boolean(options?.expiredNotice));
    setResolvedService(null);
    setPathname('/');
    window.scrollTo({top: 0, behavior: 'auto'});
  }, []);

  const navigateToTempSession = useCallback((sessionToken: string) => {
    const targetPath = `/v/${encodeURIComponent(sessionToken)}`;
    try {
      window.history.replaceState(null, '', targetPath);
    } catch {
      // Ignore history restriction errors
    }
    setExpiredNotice(false);
    setResolvedService('car');
    setPathname(targetPath);
    window.scrollTo({top: 0, behavior: 'auto'});
  }, []);

  const route = matchVisitorRoute(pathname);

  if (route.kind === 'home') {
    return (
      <VisitorHomePage
        expiredNotice={expiredNotice}
        onDismissExpiredNotice={() => setExpiredNotice(false)}
      />
    );
  }

  return (
    <div className="qreza-page-wrap">
      <div className="qreza-app-shell">
        <VisitorHeader />

        <main className="flex-1">
          {route.kind === 'qr' && (
            <ServiceDispatcher
              key={`qr:${route.token}`}
              mode="qr"
              token={route.token}
              onSessionCreated={navigateToTempSession}
              onNavigateHome={navigateHome}
              onServiceResolved={setResolvedService}
            />
          )}
          {route.kind === 'view_session' && (
            <ServiceDispatcher
              key={`view:${route.sessionToken}`}
              mode="view_session"
              sessionToken={route.sessionToken}
              onNavigateHome={navigateHome}
              onServiceResolved={setResolvedService}
            />
          )}
          {route.kind === 'not_found' && (
            <VisitorNotFoundPage onReturnHome={() => navigateHome()} />
          )}
        </main>

        <footer className="mt-8 border-t border-[rgba(255,255,255,0.06)] pt-5 text-center">
          <div className="font-brand text-[1.05rem] font-bold text-[#D4AF62]">
            QREZA
          </div>
          <div className="font-en mt-1 text-[0.72rem] uppercase text-[#9A968F]">
            {resolvedService === 'personal'
              ? 'Smart Executive Identity'
              : 'Smart Vehicle Communication'}
          </div>
          <p className="mt-2.5 text-[0.72rem] text-[#6E6A63]">
            {resolvedService === 'personal'
              ? 'بطاقة هوية رقمية عبر منصة QREZA — تُعرض البيانات المصرح بها فقط'
              : 'التواصل يتم بخصوصية تامة عبر منصة QREZA دون كشف بيانات الزائر'}
          </p>
        </footer>
      </div>
    </div>
  );
}
