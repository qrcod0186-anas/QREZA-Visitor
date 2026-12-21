export function PersonalCardHeroArtwork() {
  return (
    <div className="qreza-vehicle-showcase">
      <div className="qreza-ambient-beam" aria-hidden="true" />
      <svg
        className="relative z-[2] h-auto w-[78%] max-w-[265px] drop-shadow-[0_10px_20px_rgba(0,0,0,0.85)]"
        viewBox="0 0 440 245"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="شعار البطاقة الشخصية الرقمية QR ID"
      >
        <defs>
          <linearGradient
            id="qrezaPersonalGoldOutline"
            x1="80"
            y1="20"
            x2="360"
            y2="175"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#D4AF62" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#E8CD8C" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#D4AF62" stopOpacity="0.45" />
          </linearGradient>
          <linearGradient
            id="qrezaPersonalCardFill"
            x1="100"
            y1="24"
            x2="340"
            y2="172"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#24211C" />
            <stop offset="100%" stopColor="#141414" />
          </linearGradient>
          <linearGradient
            id="qrezaPersonalWordGrad"
            x1="220"
            y1="192"
            x2="355"
            y2="232"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#F2DFAC" />
            <stop offset="50%" stopColor="#D4AF62" />
            <stop offset="100%" stopColor="#B89042" />
          </linearGradient>
        </defs>

        {/* Executive Digital Card Body */}
        <rect
          x="88"
          y="24"
          width="264"
          height="148"
          rx="18"
          fill="url(#qrezaPersonalCardFill)"
          stroke="url(#qrezaPersonalGoldOutline)"
          strokeWidth="2"
        />

        {/* Top Accent Shimmer Line */}
        <line
          x1="138"
          y1="24"
          x2="302"
          y2="24"
          stroke="#E8CD8C"
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        {/* Profile Avatar Silhouette Circle */}
        <circle
          cx="154"
          cy="94"
          r="30"
          fill="#1A1A1A"
          stroke="url(#qrezaPersonalGoldOutline)"
          strokeWidth="2"
        />
        <circle cx="154" cy="84" r="10.5" fill="rgba(232, 205, 140, 0.85)" />
        <path
          d="M134 114C137 103 145 98 154 98C163 98 171 103 174 114"
          stroke="rgba(232, 205, 140, 0.85)"
          strokeWidth="2.4"
          strokeLinecap="round"
        />

        {/* Abstract Identity Lines (No fake data) */}
        <rect
          x="206"
          y="66"
          width="112"
          height="10"
          rx="5"
          fill="rgba(232, 205, 140, 0.78)"
        />
        <rect
          x="206"
          y="88"
          width="82"
          height="7"
          rx="3.5"
          fill="rgba(212, 175, 98, 0.42)"
        />
        <rect
          x="206"
          y="108"
          width="96"
          height="6"
          rx="3"
          fill="rgba(255, 255, 255, 0.14)"
        />
        <rect
          x="206"
          y="124"
          width="66"
          height="6"
          rx="3"
          fill="rgba(255, 255, 255, 0.1)"
        />

        {/* Subtle Contact Action Pills */}
        <circle
          cx="132"
          cy="149"
          r="6"
          fill="rgba(212, 175, 98, 0.18)"
          stroke="rgba(212, 175, 98, 0.55)"
          strokeWidth="1.2"
        />
        <circle
          cx="154"
          cy="149"
          r="6"
          fill="rgba(212, 175, 98, 0.18)"
          stroke="rgba(212, 175, 98, 0.55)"
          strokeWidth="1.2"
        />
        <circle
          cx="176"
          cy="149"
          r="6"
          fill="rgba(212, 175, 98, 0.18)"
          stroke="rgba(212, 175, 98, 0.55)"
          strokeWidth="1.2"
        />

        {/* Decorative Non-Scannable Emblem Mark */}
        <rect
          x="298"
          y="134"
          width="24"
          height="24"
          rx="6"
          stroke="rgba(212, 175, 98, 0.5)"
          strokeWidth="1.4"
        />
        <rect x="304" y="140" width="6" height="6" rx="1" fill="#D4AF62" />
        <line
          x1="312"
          y1="148"
          x2="316"
          y2="152"
          stroke="#E8CD8C"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        {/* Bottom Typography: "QR" + "ID" */}
        <g transform="translate(0, 4)">
          <text
            x="166"
            y="226"
            textAnchor="middle"
            fontFamily="'Plus Jakarta Sans', sans-serif"
            fontWeight="800"
            fontSize="38"
            letterSpacing="3"
            fill="#161616"
            stroke="rgba(212, 175, 98, 0.5)"
            strokeWidth="1.3"
          >
            QR
          </text>
          <text
            x="266"
            y="226"
            textAnchor="middle"
            fontFamily="'Plus Jakarta Sans', sans-serif"
            fontWeight="800"
            fontSize="38"
            letterSpacing="3"
            fill="url(#qrezaPersonalWordGrad)"
          >
            ID
          </text>
        </g>
      </svg>
    </div>
  );
}
