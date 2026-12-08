import type { IpcResult } from '../../../shared/api'

export function formatPercent(value: number | undefined): string {
  return value === undefined ? '—' : `${value.toFixed(1)}%`
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value)
}

export function ipcError<T>(result: IpcResult<T>): string | undefined {
  return result.ok ? undefined : result.error.message
}
