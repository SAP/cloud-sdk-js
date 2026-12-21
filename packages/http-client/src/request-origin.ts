import axios from 'axios';
import type { AxiosRequestConfig } from 'axios';

/**
 * Distinguish origin violations from recoverable HTTP failures during CSRF fetching.
 * @internal
 */
export class RequestOriginError extends Error {
  /**
   * Create an origin-validation error without exposing sensitive request URLs.
   */
  constructor() {
    super('Request origin must match the destination origin.');
    this.name = 'RequestOriginError';
  }
}

/**
 * Ensure the effective request URL belongs to the destination's origin.
 * @param request - Request URL configuration resolved according to Axios rules.
 * @param destinationUrl - URL of the destination whose credentials are applied.
 * @throws If either URL is invalid or the request changes the destination's origin.
 * @internal
 */
export function assertSameOrigin(
  request: Pick<AxiosRequestConfig, 'url' | 'baseURL' | 'allowAbsoluteUrls'>,
  destinationUrl: string
): void {
  let isSameOrigin = false;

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
    const destination = new URL(destinationUrl);

    isSameOrigin =
      ['http:', 'https:'].includes(requestUrl.protocol) &&
      requestUrl.origin === destination.origin;
  } catch {
    // Fail closed without including URLs that could contain credentials in the error.
  }

  if (!isSameOrigin) {
    throw new RequestOriginError();
  }
}
