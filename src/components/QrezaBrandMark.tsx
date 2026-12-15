export function QrezaBrandMark({className = ''}: {className?: string}) {
  return (
    <span
      dir="ltr"
      className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 ${className}`}
    >
      <svg
        className="h-6 w-6 shrink-0 text-[#D4AF62]"
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect
          x="3"
          y="3"
          width="22"
          height="22"
          rx="6"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <path d="M9 9H13V13H9V9Z" fill="currentColor" />
        <path d="M15 9H19V13H15V9Z" stroke="currentColor" strokeWidth="1.5" />
        <path d="M9 15H13V19H9V15Z" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M15.5 15.5L20 20"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
      <span className="qreza-brand-wordmark font-brand">QREZA</span>
    </span>
  );
}
