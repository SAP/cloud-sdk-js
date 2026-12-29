import nock from 'nock';
import axios from 'axios';
import { createLogger } from '@sap-cloud-sdk/util';
import { circuitBreaker, retry, timeout } from '@sap-cloud-sdk/resilience';
import { circuitBreakers } from '@sap-cloud-sdk/resilience/internal';
import { csrf } from './csrf-token-middleware';
import { executeHttpRequest } from './http-client';

describe('CSRF middleware', () => {
  const host = 'http://example.com';
  const csrfResponseHeaders = {
    'x-csrf-token': 'xCsrfTokenValue'
  };
  const csrfFetchHeader = {
    'x-csrf-token': 'Fetch',
    'content-length': 0
  };
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('does nothing for GET requests', async () => {
    nock(host).get('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'GET', url: 'some/path' }
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does nothing if header is already present', async () => {
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        headers: { 'x-csrf-token': 'tokenAlreadyThere' }
      }
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not fail if header can not fetched from response', async () => {
    nock(host).head('/some/path').reply(500, {});
    nock(host).head('/some/path/').reply(500, {});
    nock(host).post('/some/path').reply(200, {});
    await expect(
      executeHttpRequest({ url: host }, { method: 'POST', url: 'some/path' })
    ).resolves.not.toThrow();
  });

  it('fetches and adds the csrf token without cookie', async () => {
    nock(host).head('/some/path/').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path' }
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'POST',
        headers: csrfResponseHeaders,
        url: 'some/path'
      })
    );
  });

  it('fetches and adds the csrf token with cookie', async () => {
    nock(host)
      .head('/some/path/')
      .reply(200, {}, { ...csrfResponseHeaders, 'set-cookie': 'cookieValue' });
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path' }
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'POST',
        headers: { ...csrfResponseHeaders, cookie: 'cookieValue' },
        url: 'some/path'
      })
    );
  });

  it('fetches and adds the csrf token with cookie and merge existing cookies', async () => {
    nock(host)
      .head('/some/path/')
      .reply(200, {}, { ...csrfResponseHeaders, 'set-cookie': 'cookieValue' });
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        headers: { cookie: 'existingCookie' }
      }
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'POST',
        headers: {
          ...csrfResponseHeaders,
          cookie: 'existingCookie;cookieValue'
        },
        url: 'some/path'
      })
    );
  });

  it('fetches headers from "/some/path/" first, without sending data', async () => {
    nock(host).head('/some/path/').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path' }
    );

    expect(spy).toHaveBeenNthCalledWith(
      1,
      expect.not.objectContaining({
        data: expect.anything(),
        params: expect.anything(),
        parameterEncoder: expect.anything()
      })
    );
  });

  it('fetches header from "/some/path" if "/some/path/" fails', async () => {
    nock(host).head('/some/path/').reply(500, {}, {});
    nock(host).head('/some/path').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path' }
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'head',
        headers: csrfFetchHeader,
        url: 'some/path'
      })
    );
  });

  it('fetches header from "/some/path" if "/some/path/" does not return a token', async () => {
    nock(host).head('/some/path/').reply(200, {}, {});
    nock(host).head('/some/path').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path' }
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'head',
        headers: csrfFetchHeader,
        url: 'some/path'
      })
    );
  });

  it('is possible to add a timeout to the CSRF request', async () => {
    nock(host)
      .head('/some/path/')
      .delay(1000)
      .reply(200, {}, csrfResponseHeaders);
    nock(host)
      .head('/some/path')
      .delay(1000)
      .reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        middleware: [csrf({ middleware: [timeout(500)] })]
      },
      { fetchCsrfToken: false }
    );
    expect(spy).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ method: 'POST', headers: {}, url: 'some/path' })
    );
  });

  it('is possible to add CB to the CSRF request', async () => {
    nock(host).head('/some/path/').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        middleware: [csrf({ middleware: [circuitBreaker()] })]
      },
      { fetchCsrfToken: false }
    );
    expect(Object.keys(circuitBreakers)).toEqual([
      'http://example.com::tenant_id'
    ]);
  });

  it('fetches headers without parameters at resource URL', async () => {
    nock(host).head('/some/path/').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path?paraKey=paraValue').reply(200, {});
    const spy = jest.spyOn(axios, 'request');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path', params: { paraKey: 'paraValue' } }
    );
    expect(spy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: 'head',
        headers: csrfFetchHeader,
        url: 'some/path/'
      })
    );
  });

  it('fetches the token from custom URL', async () => {
    nock(host).head('/alternative/path').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    await expect(
      executeHttpRequest(
        { url: host },
        {
          method: 'POST',
          url: 'some/path',
          middleware: [csrf({ url: 'http://example.com/alternative/path' })]
        },
        { fetchCsrfToken: false }
      )
    ).resolves.not.toThrow();
  });

  it('logs a warning when the CSRF token URL has a different host than the request URL', async () => {
    const csrfHost = 'http://other.example.com';
    nock(csrfHost).head('/csrf').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const logger = createLogger('csrf-middleware');
    const warnSpy = jest.spyOn(logger, 'warn');
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        middleware: [csrf({ url: `${csrfHost}/csrf` })]
      },
      { fetchCsrfToken: false }
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('different host')
    );
  });

  it('does not log request headers or query parameters if the CSRF token request fails', async () => {
    nock(host).head(/.*/).times(2).reply(500, {});
    nock(host).post(/.*/).reply(200, {});
    const logger = createLogger('csrf-middleware');
    const warnSpy = jest.spyOn(logger, 'warn');
    await executeHttpRequest(
      {
        url: host,
        authentication: 'BasicAuthentication',
        username: 'user',
        password: 'secretPassword'
      },
      {
        method: 'POST',
        url: 'some/path?$filter=secretFilter',
        headers: { 'proxy-authorization': 'Bearer secretProxyToken' }
      }
    );

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to get CSRF token with HEAD request to URL: some/path. Response status: 500.'
    );
    const loggedArgs = warnSpy.mock.calls.flat();
    loggedArgs.forEach(arg => {
      expect(typeof arg).toBe('string');
      expect(arg).not.toMatch(/secret|authorization/i);
    });
  });

  it('does not log the destination URL if the CSRF token request times out', async () => {
    nock(host).head(/.*/).times(2).delay(1000).reply(200, {});
    nock(host).post(/.*/).reply(200, {});
    const logger = createLogger('csrf-middleware');
    const warnSpy = jest.spyOn(logger, 'warn');
    await executeHttpRequest(
      { url: `${host}?apiKey=secretKey` },
      {
        method: 'POST',
        url: 'some/path',
        middleware: [csrf({ middleware: [timeout(100)] })]
      },
      { fetchCsrfToken: false }
    );

    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to get CSRF token with HEAD request to URL: some/path. The request failed without a response, e.g. due to a timeout or network error.'
    );
    expect(warnSpy.mock.calls.flat().join()).not.toContain('secret');
  });

  it('logs the error code if the CSRF token request fails without a response', async () => {
    nock(host)
      .head(/.*/)
      .times(2)
      .replyWithError(
        Object.assign(new Error('secretMessage'), { code: 'ECONNREFUSED' })
      );
    nock(host).post(/.*/).reply(200, {});
    const logger = createLogger('csrf-middleware');
    const warnSpy = jest.spyOn(logger, 'warn');
    await executeHttpRequest(
      { url: host },
      { method: 'POST', url: 'some/path' }
    );

    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to get CSRF token with HEAD request to URL: some/path. Error code: ECONNREFUSED.'
    );
    expect(warnSpy.mock.calls.flat().join()).not.toContain('secret');
  });

  it('logs the response status if the CSRF token request fails with a retry middleware', async () => {
    nock(host).head(/.*/).times(2).reply(403, {});
    nock(host).post(/.*/).reply(200, {});
    const logger = createLogger('csrf-middleware');
    const warnSpy = jest.spyOn(logger, 'warn');
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        middleware: [csrf({ middleware: [retry(1)] })]
      },
      { fetchCsrfToken: false }
    );

    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to get CSRF token with HEAD request to URL: some/path. Response status: 403.'
    );
  });

  it('does not log a warning when the CSRF token URL has the same host as the request URL', async () => {
    nock(host).head('/alternative/path').reply(200, {}, csrfResponseHeaders);
    nock(host).post('/some/path').reply(200, {});
    const logger = createLogger('csrf-middleware');
    const warnSpy = jest.spyOn(logger, 'warn');
    await executeHttpRequest(
      { url: host },
      {
        method: 'POST',
        url: 'some/path',
        middleware: [csrf({ url: `${host}/alternative/path` })]
      },
      { fetchCsrfToken: false }
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('different host')
    );
  });
});
