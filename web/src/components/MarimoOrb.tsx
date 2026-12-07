import React from 'react';

export type MarimoOrbState = 'idle' | 'thinking' | 'reading' | 'settled' | 'sleepy';

interface MarimoOrbProps {
  state: MarimoOrbState;
  hasDue?: boolean;
  size?: number;
}

export const MarimoOrb: React.FC<MarimoOrbProps> = ({ state, hasDue = false, size = 40 }) => {
  const titleMap: Record<MarimoOrbState, string> = {
    idle: hasDue ? 'Marimo is resting (reminder due)' : 'Marimo is resting calmly',
    thinking: 'Marimo is thinking',
    reading: 'Marimo is reading or using a tool',
    settled: 'Marimo saved your update',
    sleepy: 'Marimo is sleepy (local model disconnected)'
  };

  const pupilOffsetX = state === 'thinking' ? 24.4 : state === 'reading' ? 24.1 : 22.2;
  const pupilOffsetY = state === 'thinking' ? 29.8 : state === 'reading' ? 30.8 : 30.4;

  return (
    <div
      className={`marimo-orb ${state}${hasDue ? ' has-due' : ''}`}
      style={{ width: size, height: size }}
      title={titleMap[state]}
      aria-label={titleMap[state]}
    >
      <span className="marimo-ripple" aria-hidden="true" />
      <span className="marimo-aura" aria-hidden="true" />
      {hasDue && <span className="marimo-due-dot" aria-hidden="true" />}
      <svg
        className="marimo-orb-svg"
        viewBox="0 0 64 64"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="marimoGrad" cx="42%" cy="35%" r="65%">
            <stop offset="0%" stopColor="#6B9E44" />
            <stop offset="55%" stopColor="#3F6D27" />
            <stop offset="100%" stopColor="#264718" />
          </radialGradient>
        </defs>

        <g className="marimo-orb-body">
          {/* Little waving moss arms inspired by marimo-logo.png */}
          <path
            d="M11 35 C6 33, 5 27, 8 25 C10 24, 12 27, 13 30"
            fill="#4A7A2E"
            stroke="#264718"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M53 35 C58 33, 59 27, 56 25 C54 24, 52 27, 51 30"
            fill="#4A7A2E"
            stroke="#264718"
            strokeWidth="1.2"
            strokeLinecap="round"
          />

          {/* Fuzzy moss ball silhouette */}
          <path
            d="M32 9 L35 11 L39 9.5 L41 12 L45 11.5 L46 14.5 L50 15 L49.5 18.5 L53.5 20.5 L52 24 L55.5 26.5 L53.5 30 L56 33.5 L53.5 36.5 L55 40.5 L51.5 43 L52.5 46.5 L48.5 48 L48 51.5 L44 51.5 L42.5 54.5 L38.5 53.5 L36 56 L32 54.5 L28 56 L25.5 53.5 L21.5 54.5 L20 51.5 L16 51.5 L15.5 48 L11.5 46.5 L12.5 43 L9 40.5 L10.5 36.5 L8 33.5 L10.5 30 L8.5 26.5 L12 24 L10.5 20.5 L14.5 18.5 L14 15 L18 14.5 L19 11.5 L23 12 L25 9.5 L29 11 Z"
            fill="url(#marimoGrad)"
            stroke="#244316"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />

          {/* Soft inner highlight */}
          <ellipse cx="26" cy="21" rx="9" ry="5" fill="rgba(165, 214, 118, 0.18)" />

          {/* Rosy cheeks */}
          <ellipse cx="18.5" cy="38.5" rx="3.3" ry="1.9" fill="#C97E7B" opacity="0.82" />
          <ellipse cx="45.5" cy="38.5" rx="3.3" ry="1.9" fill="#C97E7B" opacity="0.82" />

          {/* Eyes */}
          {state === 'sleepy' ? (
            <>
              <path
                d="M19.5 32.5 Q23.5 35 27.5 32.5"
                fill="none"
                stroke="#172415"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              <path
                d="M36.5 32.5 Q40.5 35 44.5 32.5"
                fill="none"
                stroke="#172415"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
            </>
          ) : (
            <>
              <g className="marimo-eye">
                <circle cx="23.5" cy="32" r="4.5" fill="#172415" stroke="#F4F6EE" strokeWidth="1.1" />
                <circle cx={pupilOffsetX} cy={pupilOffsetY} r="1.6" fill="#FFFFFF" />
                <circle cx="25.2" cy="33.5" r="0.8" fill="#FFFFFF" opacity="0.85" />
              </g>
              <g className="marimo-eye">
                <circle cx="40.5" cy="32" r="4.5" fill="#172415" stroke="#F4F6EE" strokeWidth="1.1" />
                <circle cx={pupilOffsetX + 17} cy={pupilOffsetY} r="1.6" fill="#FFFFFF" />
                <circle cx="42.2" cy="33.5" r="0.8" fill="#FFFFFF" opacity="0.85" />
              </g>
            </>
          )}

          {/* Mouth adapts subtly by state */}
          {state === 'thinking' ? (
            <circle cx="32" cy="40.5" r="2.1" fill="#A64E52" stroke="#1E3518" strokeWidth="0.9" />
          ) : state === 'reading' ? (
            <path
              d="M28.5 39.5 Q32 42 35.5 39.5"
              fill="none"
              stroke="#1E3518"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          ) : state === 'sleepy' ? (
            <ellipse cx="32" cy="40.5" rx="2.1" ry="1.4" fill="#9E5659" stroke="#1E3518" strokeWidth="0.9" />
          ) : (
            <path
              d="M28 38.5 Q32 44.5 36 38.5 Z"
              fill="#C75C61"
              stroke="#1E3518"
              strokeWidth="1"
              strokeLinejoin="round"
            />
          )}

          {/* Tiny ambient sparkle when thinking, reading, or settled */}
          {(state === 'thinking' || state === 'reading' || state === 'settled') && (
            <path
              d="M52 10 L53 12.5 L55.5 13.5 L53 14.5 L52 17 L51 14.5 L48.5 13.5 L51 12.5 Z"
              fill="#7CB368"
            />
          )}
        </g>
      </svg>
    </div>
  );
};
