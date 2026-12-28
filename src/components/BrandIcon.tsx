import { memo, useId } from "react"

type Props = {
  className?: string
  size?: number
}

/** 连涨天梯原创品牌图标（赤金阶梯 · Momentum Ladder），与桌面/移动端/官网图标保持一致。 */
export const BrandIcon = memo(function BrandIcon({ className, size = 24 }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id={`${uid}-bg`} cx="28%" cy="18%" r="92%">
          <stop offset="0%" stopColor="#1b2436" />
          <stop offset="55%" stopColor="#0f1522" />
          <stop offset="100%" stopColor="#090c14" />
        </radialGradient>
        <linearGradient id={`${uid}-s1`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#9f1239" />
          <stop offset="100%" stopColor="#e11d48" />
        </linearGradient>
        <linearGradient id={`${uid}-s2`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#be123c" />
          <stop offset="100%" stopColor="#f43f5e" />
        </linearGradient>
        <linearGradient id={`${uid}-s3`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#e11d48" />
          <stop offset="100%" stopColor="#fb7185" />
        </linearGradient>
        <linearGradient id={`${uid}-s4`} x1="0" y1="1" x2="0.8" y2="0">
          <stop offset="0%" stopColor="#f43f5e" />
          <stop offset="55%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#fde047" />
        </linearGradient>
        <linearGradient id={`${uid}-arc`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#fb7185" stopOpacity="0.35" />
          <stop offset="65%" stopColor="#fbbf24" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#fef08a" stopOpacity="1" />
        </linearGradient>
      </defs>
      <rect width="1024" height="1024" rx="224" fill={`url(#${uid}-bg)`} />
      <path
        d="M 220 598 Q 474 470 732 204"
        fill="none"
        stroke={`url(#${uid}-arc)`}
        strokeWidth="36"
        strokeLinecap="round"
      />
      <path
        d="M 654 202 L 742 194 L 734 282"
        fill="none"
        stroke="#fef08a"
        strokeWidth="36"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="196" y="666" width="124" height="170" rx="28" fill={`url(#${uid}-s1)`} />
      <rect x="356" y="556" width="124" height="280" rx="28" fill={`url(#${uid}-s2)`} />
      <rect x="516" y="440" width="124" height="396" rx="28" fill={`url(#${uid}-s3)`} />
      <rect x="676" y="320" width="144" height="516" rx="30" fill={`url(#${uid}-s4)`} />
    </svg>
  )
})
