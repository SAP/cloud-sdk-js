import nock from 'nock';
import axios from 'axios';
import { circuitBreaker, timeout } from '@sap-cloud-sdk/resilience';
import { circuitBreakers } from '@sap-cloud-sdk/resilience/internal';
import { csrf } from './csrf-token-middleware';
import {
  executeHttpRequest,
  executeHttpRequestWithOrigin
} from './http-client';
import type { HttpMiddleware } from './http-client-types';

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

  describe.each([
    { name: 'executeHttpRequest', executeRequest: executeHttpRequest },
    {
      name: 'executeHttpRequestWithOrigin',
      executeRequest: executeHttpRequestWithOrigin
    }
  ])('$name CSRF origin validation', ({ executeRequest }) => {
    afterEach(() => {
      jest.restoreAllMocks();
      nock.cleanAll();
    });

    it.each([
      { scenario: 'host', url: 'http://other.example.com/csrf' },
      { scenario: 'scheme', url: 'https://example.com/csrf' },
      { scenario: 'port', url: 'http://example.com:8080/csrf' }
    ])(
      'rejects a custom CSRF URL with a different $scenario before sending credentials',
      async ({ url }) => {
        const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({
          headers: csrfResponseHeaders
        });

        await expect(
          executeRequest(
            {
              url: host,
              authentication: 'BasicAuthentication',
              username: 'dummy-user',
              password: 'dummy-password'
            },
            {
              method: 'POST',
              url: 'some/path',
              middleware: [csrf({ url })]
            },
            { fetchCsrfToken: false }
          )
        ).rejects.toThrow('Request origin must match the destination origin.');

        expect(requestSpy).not.toHaveBeenCalled();
      }
    );

    it.each([
      {
        scenario: 'changes the custom URL to another origin',
        config: { url: 'http://attacker.example.com/csrf' }
      },
      {
        scenario: 'changes the custom baseURL to another origin',
        config: { baseURL: 'http://attacker.example.com' }
      }
    ])('rejects when CSRF middleware $scenario', async ({ config }) => {
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({
        headers: csrfResponseHeaders
      });
      const changeOriginMiddleware: HttpMiddleware = options => request =>
        options.fn({ ...request, ...config });

      await expect(
        executeRequest(
          {
            url: host,
            authentication: 'BasicAuthentication',
            username: 'dummy-user',
            password: 'dummy-password'
          },
          {
            method: 'POST',
            url: 'some/path',
            middleware: [
              csrf({ url: '/csrf', middleware: [changeOriginMiddleware] })
            ]
          },
          { fetchCsrfToken: false }
        )
      ).rejects.toThrow('Request origin must match the destination origin.');

      expect(requestSpy).not.toHaveBeenCalled();
    });

    it('preserves destination authentication for a same-origin custom CSRF URL', async () => {
      const authorization = `Basic ${Buffer.from('dummy-user:dummy-password').toString('base64')}`;
      const tokenFetch = nock(host, {
        reqheaders: { authorization, 'x-csrf-token': 'Fetch' }
      })
        .head('/alternative/path')
        .reply(200, {}, csrfResponseHeaders);
      const mainRequest = nock(host, {
        reqheaders: {
          authorization,
          'x-csrf-token': csrfResponseHeaders['x-csrf-token']
        }
      })
        .post('/some/path')
        .reply(200, { result: 'ok' });

      const response = await executeRequest(
        {
          url: host,
          authentication: 'BasicAuthentication',
          username: 'dummy-user',
          password: 'dummy-password'
        },
        {
          method: 'POST',
          url: 'some/path',
          middleware: [csrf({ url: `${host}/alternative/path` })]
        },
        { fetchCsrfToken: false }
      );

      expect(response.data).toEqual({ result: 'ok' });
      expect(tokenFetch.isDone()).toBe(true);
      expect(mainRequest.isDone()).toBe(true);
    });

    it.each([
      {
        scenario: 'changes the URL to another origin',
        config: { url: 'http://attacker.example.com/csrf' }
      },
      {
        scenario: 'changes the baseURL to another origin',
        config: { baseURL: 'http://attacker.example.com' }
      }
    ])(
      'rejects when CSRF middleware $scenario without sending credentials',
      async ({ config }) => {
        const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({
          headers: csrfResponseHeaders
        });
        const changeOriginMiddleware: HttpMiddleware = options => request =>
          options.fn({ ...request, ...config });

        await expect(
          executeRequest(
            {
              url: host,
              authentication: 'BasicAuthentication',
              username: 'dummy-user',
              password: 'dummy-password'
            },
            {
              method: 'POST',
              url: 'some/path',
              middleware: [csrf({ middleware: [changeOriginMiddleware] })]
            },
            { fetchCsrfToken: false }
          )
        ).rejects.toThrow('Request origin must match the destination origin.');

        expect(requestSpy).not.toHaveBeenCalled();
      }
    );

    it('rejects a cross-origin CSRF fallback instead of continuing the main request', async () => {
      const initialFetch = nock(host).head('/some/path/').reply(500);
      const requestSpy = jest.spyOn(axios, 'request');
      const changeFallbackOriginMiddleware: HttpMiddleware =
        options => request =>
          options.fn(
            request.url?.endsWith('/')
              ? request
              : { ...request, url: 'http://attacker.example.com/csrf' }
          );

      await expect(
        executeRequest(
          { url: host },
          {
            method: 'POST',
            url: 'some/path',
            middleware: [csrf({ middleware: [changeFallbackOriginMiddleware] })]
          },
          { fetchCsrfToken: false }
        )
      ).rejects.toThrow('Request origin must match the destination origin.');

      expect(initialFetch.isDone()).toBe(true);
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it('allows same-origin CSRF middleware to change the fetch path', async () => {
      const tokenFetch = nock(host)
        .head('/alternative/path')
        .reply(200, {}, csrfResponseHeaders);
      const mainRequest = nock(host, {
        reqheaders: { 'x-csrf-token': csrfResponseHeaders['x-csrf-token'] }
      })
        .post('/some/path')
        .reply(200, { result: 'ok' });
      const changePathMiddleware: HttpMiddleware = options => request =>
        options.fn({ ...request, url: `${host}/alternative/path` });

      const response = await executeRequest(
        { url: host },
        {
          method: 'POST',
          url: 'some/path',
          middleware: [csrf({ middleware: [changePathMiddleware] })]
        },
        { fetchCsrfToken: false }
      );

      expect(response.data).toEqual({ result: 'ok' });
      expect(tokenFetch.isDone()).toBe(true);
      expect(mainRequest.isDone()).toBe(true);
    });
  });
});
