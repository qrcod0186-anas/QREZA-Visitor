import {QrezaBrandMark} from './QrezaBrandMark';

export function VisitorHeader() {
  return (
    <header className="qreza-header">
      <a
        href="/"
        aria-label="QREZA — الصفحة الرئيسية"
        className="inline-flex min-h-[44px] items-center rounded-lg px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF62]"
      >
        <QrezaBrandMark />
      </a>
      <div className="qreza-brand-subtitle font-en">CAR VISITOR</div>
    </header>
  );
}
