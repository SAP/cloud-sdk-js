import axios from 'axios';
import type { AxiosRequestConfig } from 'axios';
import type { BasicProxyConfiguration } from '@sap-cloud-sdk/connectivity';

/**
 * Distinguish request-policy violations from recoverable HTTP failures during CSRF fetching.
 * @internal
 */
export class RequestOriginError extends Error {
  /**
   * Create a validation error without exposing sensitive request configuration.
   * @param message - Description of the violated request policy.
   */
  constructor(message = 'Request origin must match the destination origin.') {
    super(message);
    this.name = 'RequestOriginError';
  }
}

/**
 * Ensure the request uses the destination's origin and a trusted transport.
 * @param request - Complete request configuration resolved according to Axios rules.
 * @param destinationUrl - URL of the destination whose credentials are applied.
 * @param destinationProxy - Trusted proxy configuration captured from the destination.
 * @throws If the URL changes origin or the proxy is not trusted.
 * @internal
 */
export function assertSameOrigin(
  request: AxiosRequestConfig,
  destinationUrl: string,
  destinationProxy?: BasicProxyConfiguration | false
): void {
  let isSameOrigin = false;
  let isTrustedTransport = false;

  try {
    // Query serialization cannot change the origin and must not run during validation.
    const requestUrl = new URL(
      axios.getUri({
        url: request.url,
        baseURL: request.baseURL,
        allowAbsoluteUrls: request.allowAbsoluteUrls,
        params: null
      })
    );
    // Match the SDK's HTTPS default when comparing a destination without a scheme.
    const destination = new URL(
      destinationUrl.includes('://')
        ? destinationUrl
        : `https://${destinationUrl}`
    );

    isSameOrigin =
      ['http:', 'https:'].includes(requestUrl.protocol) &&
      requestUrl.origin === destination.origin;
    const proxyOrigin = parseProxyOrigin(request.proxy);
    isTrustedTransport =
      request.proxy === false ||
      (!!proxyOrigin && proxyOrigin === parseProxyOrigin(destinationProxy));
  } catch {
    // Fail closed without including URLs that could contain credentials in the error.
  }

  if (!isSameOrigin) {
    throw new RequestOriginError();
  }
  if (!isTrustedTransport) {
    throw new RequestOriginError(
      'Request transport must match the destination configuration.'
    );
  }
}

/**
 * Parse a comparable origin from proxy endpoint fields.
 * @param proxy - Proxy configuration containing the protocol, hostname or host, and port.
 * @returns The normalized origin, or undefined when no proxy is configured.
 * @throws If malformed endpoint fields cannot be parsed; the request guard rejects the request.
 */
function parseProxyOrigin(
  proxy: AxiosRequestConfig['proxy'] | BasicProxyConfiguration
): string | undefined {
  if (!proxy) {
    return;
  }
  const protocol = (proxy.protocol || 'http').replace(/:$/, '').toLowerCase();
  // Axios prefers hostname over host when choosing the proxy connection endpoint.
  const hostname = (proxy as { hostname?: string }).hostname || proxy.host;
  const host =
    hostname.includes(':') && !hostname.startsWith('[')
      ? `[${hostname}]`
      : hostname;
  const port = proxy.port ?? (protocol === 'https' ? 443 : 80);
  return new URL(`${protocol}://${host}:${port}`).origin;
}
