import type { WingmanApi } from '../../shared/api'

declare global {
  interface Window {
    wingman: WingmanApi
  }
}

export {}
