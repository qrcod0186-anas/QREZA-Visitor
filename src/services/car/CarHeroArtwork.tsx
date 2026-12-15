export function CarHeroArtwork() {
  return (
    <div className="qreza-vehicle-showcase">
      <div className="qreza-ambient-beam" aria-hidden="true" />
      <svg
        className="relative z-[2] h-auto w-[78%] max-w-[265px] drop-shadow-[0_10px_20px_rgba(0,0,0,0.85)]"
        viewBox="0 0 440 245"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="شعار مقدمة السيارة QR CAR"
      >
        <defs>
          <linearGradient
            id="qrezaGoldOutline"
            x1="60"
            y1="20"
            x2="380"
            y2="175"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#D4AF62" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#E8CD8C" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#D4AF62" stopOpacity="0.45" />
          </linearGradient>
          <linearGradient
            id="qrezaWindshieldTint"
            x1="220"
            y1="22"
            x2="220"
            y2="92"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#2A2722" />
            <stop offset="100%" stopColor="#141414" />
          </linearGradient>
          <linearGradient
            id="qrezaGoldWordGrad"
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

        {/* Windshield & Roofline */}
        <path
          d="M128 24C152 17 288 17 312 24L344 82C265 78 175 78 96 82L128 24Z"
          fill="url(#qrezaWindshieldTint)"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M132 27C162 21 255 21 298 26C240 36 185 55 135 80L104 80L132 27Z"
          fill="rgba(232, 205, 140, 0.08)"
        />

        {/* Left Side Mirror */}
        <path
          d="M95 79L68 74C61 73 57 78 58 84L61 91C63 94 68 95 74 94L91 92L95 79Z"
          fill="#1D1D1D"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <line
          x1="62"
          y1="84"
          x2="77"
          y2="85"
          stroke="#E8CD8C"
          strokeWidth="1.3"
          strokeLinecap="round"
        />

        {/* Right Side Mirror */}
        <path
          d="M345 79L372 74C379 73 383 78 382 84L379 91C377 94 372 95 366 94L349 92L345 79Z"
          fill="#1D1D1D"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <line
          x1="378"
          y1="84"
          x2="363"
          y2="85"
          stroke="#E8CD8C"
          strokeWidth="1.3"
          strokeLinecap="round"
        />

        {/* Hood & Fender Crease Lines */}
        <path
          d="M90 88C84 94 81 101 80 108"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M350 88C356 94 359 101 360 108"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M112 91L142 128L128 119L105 93Z"
          fill="rgba(212, 175, 98, 0.14)"
          stroke="rgba(212, 175, 98, 0.55)"
          strokeWidth="1.2"
        />
        <path
          d="M328 91L298 128L312 119L335 93Z"
          fill="rgba(212, 175, 98, 0.14)"
          stroke="rgba(212, 175, 98, 0.55)"
          strokeWidth="1.2"
        />

        {/* Left Headlight Assembly */}
        <path
          d="M84 123L146 135L156 158L114 162C96 162 84 152 82 138L84 123Z"
          fill="#171717"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M89 139C92 150 102 155 117 155L149 152"
          stroke="#E8CD8C"
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Right Headlight Assembly */}
        <path
          d="M356 123L294 135L284 158L326 162C344 162 356 152 358 138L356 123Z"
          fill="#171717"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M351 139C348 150 338 155 323 155L291 152"
          stroke="#E8CD8C"
          strokeWidth="2"
          strokeLinecap="round"
        />

        {/* Center Front Grille */}
        <path
          d="M154 136H286L268 175H172L154 136Z"
          fill="#141414"
          stroke="url(#qrezaGoldOutline)"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <line
          x1="160"
          y1="145"
          x2="280"
          y2="145"
          stroke="rgba(212, 175, 98, 0.45)"
          strokeWidth="1.5"
        />
        <line
          x1="164"
          y1="154"
          x2="276"
          y2="154"
          stroke="rgba(212, 175, 98, 0.45)"
          strokeWidth="1.5"
        />
        <line
          x1="168"
          y1="163"
          x2="272"
          y2="163"
          stroke="rgba(212, 175, 98, 0.45)"
          strokeWidth="1.5"
        />

        {/* Bottom Typography: "QR" + "CAR" */}
        <g transform="translate(0, 4)">
          <text
            x="148"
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
            x="278"
            y="226"
            textAnchor="middle"
            fontFamily="'Plus Jakarta Sans', sans-serif"
            fontWeight="800"
            fontSize="38"
            letterSpacing="3"
            fill="url(#qrezaGoldWordGrad)"
          >
            CAR
          </text>
        </g>
      </svg>
    </div>
  );
}
