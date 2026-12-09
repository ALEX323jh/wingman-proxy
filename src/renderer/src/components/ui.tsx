import type { ButtonHTMLAttributes, ReactNode } from 'react'

export type IconName =
  | 'dashboard'
  | 'accounts'
  | 'models'
  | 'usage'
  | 'logs'
  | 'settings'
  | 'gear'
  | 'plus'

export function Icon({
  name,
  size = 18,
  strokeWidth = 1.8
}: {
  name: IconName
  size?: number
  strokeWidth?: number
}) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }

  const paths: Record<IconName, ReactNode> = {
    dashboard: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="2" />
        <rect x="14" y="3" width="7" height="7" rx="2" />
        <rect x="3" y="14" width="7" height="7" rx="2" />
        <rect x="14" y="14" width="7" height="7" rx="2" />
      </>
    ),
    accounts: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      </>
    ),
    models: (
      <>
        <rect x="3" y="7" width="18" height="13" rx="2" />
        <path d="m8 7 2-3h4l2 3M8 12h8M8 16h5" />
      </>
    ),
    usage: (
      <>
        <path d="M3 3v18h18" />
        <path d="m7 16 4-4 3 3 5-7" />
      </>
    ),
    logs: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M8 13h8M8 17h6" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.42 1.42-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.04 1.56V19.6h-2v-.08a1.7 1.7 0 0 0-1.04-1.56 1.7 1.7 0 0 0-1.88.34l-.06.06-1.42-1.42.06-.06A1.7 1.7 0 0 0 9.4 15a1.7 1.7 0 0 0-1.56-1.04H7.7v-2h.14A1.7 1.7 0 0 0 9.4 10.9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 1.42-1.42.06.06a1.7 1.7 0 0 0 1.88.34A1.7 1.7 0 0 0 13.4 6.38V6.3h2v.08a1.7 1.7 0 0 0 1.04 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06 1.42 1.42-.06.06a1.7 1.7 0 0 0-.34 1.88 1.7 1.7 0 0 0 1.56 1.04h.14v2h-.14A1.7 1.7 0 0 0 19.4 15z" />
      </>
    ),
    gear: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />
  }

  return <svg {...common}>{paths[name]}</svg>
}

export function StatCard({
  label,
  value,
  detail,
  tone
}: {
  label: string
  value: string
  detail: string
  tone?: 'success' | 'muted'
}) {
  return (
    <article className="stat-card">
      <div className="stat-card__label">{label}</div>
      <div className={`stat-card__value${tone ? ` stat-card__value--${tone}` : ''}`}>{value}</div>
      <div className="stat-card__detail">{detail}</div>
    </article>
  )
}

export function Badge({
  children,
  tone = 'muted'
}: {
  children: ReactNode
  tone?: 'success' | 'warn' | 'danger' | 'muted'
}) {
  return <span className={`badge badge--${tone}`}>{children}</span>
}

export function Button({
  children,
  variant = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode
  variant?: 'primary' | 'secondary' | 'danger'
}) {
  return (
    <button
      type="button"
      className={`button button--${variant}${className ? ` ${className}` : ''}`}
      {...props}
    >
      {children}
    </button>
  )
}
