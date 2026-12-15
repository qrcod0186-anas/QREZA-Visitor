export function QrezaBrandMark({className = ''}: {className?: string}) {
  return (
    <span className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 ${className}`}>
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="32" height="32" rx="8" fill="#0F172A" />
        <rect x="6.5" y="6.5" width="7.5" height="7.5" rx="1.5" stroke="#FFFFFF" strokeWidth="2" />
        <rect x="18" y="6.5" width="7.5" height="7.5" rx="1.5" stroke="#FFFFFF" strokeWidth="2" />
        <rect x="6.5" y="18" width="7.5" height="7.5" rx="1.5" stroke="#FFFFFF" strokeWidth="2" />
        <path
          d="M18 18H21.5V21.5M25.5 21.5V25.5H21.5"
          stroke="#10B981"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="font-display text-lg font-bold tracking-tight text-[#0F172A]">
        QREZA
      </span>
    </span>
  );
}
