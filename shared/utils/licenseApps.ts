// The desktop apps that connect to Kreate with a device code (server/api/license/device/*): Klip
// edits video, Kanvas makes static ads. Both get the same license token; each reads its own part.

export const LICENSE_APPS = {
  klip: { name: 'Klip', icon: 'i-lucide-scissors' },
  kanvas: { name: 'Kanvas', icon: 'i-lucide-image' }
} as const
export type LicenseApp = keyof typeof LICENSE_APPS

/** The app a request names (Klip, which sends none, when it's missing or unknown). */
export const licenseAppOf = (value: unknown): LicenseApp => (value === 'kanvas' ? 'kanvas' : 'klip')

/** Where a person approves an app's code: /klip/activate or /kanvas/activate. */
export const activatePath = (app: LicenseApp) => `/${app}/activate`
