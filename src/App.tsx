import {useEffect, useState} from 'react';
import {VisitorHeader} from './components/VisitorHeader';
import {VisitorHomePage, VisitorNotFoundPage} from './components/VisitorHomePage';
import {matchVisitorRoute} from './lib/routeMatcher';
import {ServiceDispatcher} from './services/ServiceDispatcher';

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const handlePopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const route = matchVisitorRoute(pathname);

  return (
    <div className="flex min-h-dvh flex-col bg-[#F6F7F9] text-[#0F172A]">
      <VisitorHeader />

      <main className="flex-1">
        {route.kind === 'qr' && (
          <ServiceDispatcher token={route.token} serviceCode="car" />
        )}
        {route.kind === 'home' && <VisitorHomePage />}
        {route.kind === 'not_found' && <VisitorNotFoundPage />}
      </main>

      <footer className="border-t border-slate-200/80 bg-white/70 py-4 text-center text-xs text-slate-500">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <span>QREZA Visitor</span>
          <span className="mx-2" aria-hidden="true">
            ·
          </span>
          <span>بوابة التواصل العامة عبر رموز QR</span>
        </div>
      </footer>
    </div>
  );
}
