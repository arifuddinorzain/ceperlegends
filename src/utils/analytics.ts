export const GA_MEASUREMENT_ID = 'G-E8D1ZJ7Y4S';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

/**
 * Safely forwards custom gameplay events to Google Analytics 4 (`gtag.js`)
 * when running in a browser with the GA tag loaded.
 */
export function trackGameEvent(
  eventName: string,
  params?: Record<string, string | number | boolean | undefined>
): void {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') return;
  try {
    const cleanParams: Record<string, string | number | boolean> = {};
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) cleanParams[k] = v;
      }
    }
    window.gtag('event', eventName, cleanParams);
  } catch {
    // Non-fatal if analytics is blocked by client extensions/privacy tools
  }
}

