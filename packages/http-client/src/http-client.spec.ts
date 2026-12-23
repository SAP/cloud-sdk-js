import https from 'https';
import { createPublicKey } from 'node:crypto';
import nock from 'nock';
import { createLogger } from '@sap-cloud-sdk/util';
import axios from 'axios';
import { timeout } from '@sap-cloud-sdk/resilience';
import * as jwtLib from 'jsonwebtoken';
import {
  circuitBreakers,
  circuitBreaker
} from '@sap-cloud-sdk/resilience/internal';
import { registerDestination } from '@sap-cloud-sdk/connectivity';
import { registerDestinationCache } from '@sap-cloud-sdk/connectivity/internal';
import {
  basicMultipleResponse,
  connectivityProxyConfigMock,
  defaultDestination,
  destinationBindingClientSecretMock,
  jku,
  mockClientCredentialsGrantCall,
  mockFetchDestinationCalls,
  mockServiceBindings,
  mockUserTokenGrantCall,
  privateKey,
  providerServiceToken,
  providerXsuaaUrl,
  subscriberServiceToken,
  subscriberUserToken,
  testTenants,
  xsuaaBindingMock,
  publicKey
} from '@sap-cloud-sdk/test-util-internal';
import * as csrf from './csrf-token-middleware';
import {
  buildHttpRequest,
  buildRequestWithMergedHeadersAndQueryParameters,
  encodeAllParameters,
  executeHttpRequest,
  oDataTypedClientParameterEncoder,
  executeHttpRequestWithOrigin,
  buildHttpRequestConfigWithOrigin
} from './http-client';
import type {
  DestinationHttpRequestConfig,
  HttpMiddleware,
  HttpMiddlewareOptions,
  HttpRequestConfig,
  HttpRequestConfigWithOrigin,
  HttpResponse
} from './http-client-types';
import type { ProxyConfiguration } from '@sap-cloud-sdk/connectivity/src';
import type {
  DestinationWithName,
  Destination,
  HttpDestination
} from '@sap-cloud-sdk/connectivity';

describe('generic http client', () => {
  type RedirectHook = NonNullable<axios.AxiosRequestConfig['beforeRedirect']>;

  const httpsDestination: HttpDestination = {
    name: 'httpsDestination',
    url: 'https://example.com',
    authentication: 'BasicAuthentication',
    username: 'USERNAME',
    password: 'PASSWORD',
    sapClient: '001'
  };

  const proxyAuthorization = 'youmaypass';

  const proxyDestination: HttpDestination = {
    name: 'proxyDestination',
    url: 'http://example.com',
    authentication: 'BasicAuthentication',
    proxyType: 'Internet',
    username: 'USERNAME',
    password: 'PASSWORD',
    sapClient: '001',
    proxyConfiguration: {
      headers: {
        'Proxy-Authorization': proxyAuthorization
      },
      host: 'proxy.host',
      port: 1234,
      protocol: 'http'
    }
  };

  const destinationWithForwardingNoAuth: DestinationWithName = {
    forwardAuthToken: true,
    url: 'https://example.com',
    authentication: 'NoAuthentication',
    name: 'FORWARD-TOKEN-NOAUTH'
  };

  function responseWithPublicKey(key: string = publicKey) {
    const pubKey = createPublicKey(key);
    const jwk = pubKey.export({ format: 'jwk' });
    return {
      keys: [
        {
          use: 'sig',
          kid: 'key-id-1',
          alg: 'RS256',
          ...jwk
        }
      ]
    };
  }

  describe('buildHttpRequest', () => {
    it('creates an https request', async () => {
      const expectedHttps: DestinationHttpRequestConfig = {
        baseURL: 'https://example.com',
        headers: {
          authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ=',
          'sap-client': '001'
        },
        proxy: false
      };

      const actualHttps = await buildHttpRequest(httpsDestination);

      expect(actualHttps).toMatchObject(expectedHttps);
      expect(actualHttps.httpsAgent).toBeDefined();
    });

    it('creates an http request with a proxy configuration', async () => {
      const expectedProxy: DestinationHttpRequestConfig = {
        baseURL: 'http://example.com',
        headers: {
          authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ=',
          'sap-client': '001',
          'Proxy-Authorization': proxyAuthorization
        },
        proxy: {
          host: 'proxy.host',
          port: 1234,
          protocol: 'http'
        }
      };

      const actualProxy = await buildHttpRequest(proxyDestination);

      expect(actualProxy).toMatchObject(expectedProxy);
      expect(actualProxy.httpAgent).toBeDefined();
    });

    it('re-attaches proxy headers on same-origin redirects', async () => {
      const actualProxy = await buildHttpRequest(proxyDestination);
      const beforeRedirect = (
        actualProxy as DestinationHttpRequestConfig & {
          beforeRedirect?: RedirectHook;
        }
      ).beforeRedirect;

      const redirectOptions = {
        headers: {} as Record<string, string>,
        href: 'http://example.com/some/path/'
      };

      beforeRedirect?.(
        redirectOptions,
        { headers: {}, statusCode: 307 },
        {
          headers: {},
          method: 'GET',
          url: 'http://example.com/some/path'
        }
      );

      expect(redirectOptions.headers).toEqual({
        'Proxy-Authorization': proxyAuthorization
      });
    });

    it('does not re-attach proxy headers on cross-origin redirects', async () => {
      const actualProxy = await buildHttpRequest(proxyDestination);
      const beforeRedirect = (
        actualProxy as DestinationHttpRequestConfig & {
          beforeRedirect?: RedirectHook;
        }
      ).beforeRedirect;

      const redirectOptions = {
        headers: {} as Record<string, string>,
        href: 'http://other.example.com/some/path/'
      };

      beforeRedirect?.(
        redirectOptions,
        { headers: {}, statusCode: 307 },
        {
          headers: {},
          method: 'GET',
          url: 'http://example.com/some/path'
        }
      );

      expect(redirectOptions.headers).toEqual({});
    });

    it('does not re-attach proxy headers on subsequent same-origin redirects after a cross-origin hop', async () => {
      const actualProxy = await buildHttpRequest(proxyDestination);
      const beforeRedirect = (
        actualProxy as DestinationHttpRequestConfig & {
          beforeRedirect?: RedirectHook;
        }
      ).beforeRedirect;

      const firstRedirectOptions = {
        headers: {} as Record<string, string>,
        href: 'http://attacker.example.com/some/path/'
      };

      beforeRedirect?.(
        firstRedirectOptions,
        { headers: {}, statusCode: 307 },
        {
          headers: {},
          method: 'GET',
          url: 'http://example.com/some/path'
        }
      );

      const secondRedirectOptions = {
        headers: {} as Record<string, string>,
        href: 'http://attacker.example.com/other-path/'
      };

      beforeRedirect?.(
        secondRedirectOptions,
        { headers: {}, statusCode: 307 },
        {
          headers: {},
          method: 'GET',
          url: 'http://attacker.example.com/some/path'
        }
      );

      expect(firstRedirectOptions.headers).toEqual({});
      expect(secondRedirectOptions.headers).toEqual({});
    });

    it('does not add a redirect hook without proxy headers', async () => {
      const actualHttp = await buildHttpRequest({
        url: 'http://example.com',
        authentication: 'NoAuthentication'
      });

      expect(
        (
          actualHttp as DestinationHttpRequestConfig & {
            beforeRedirect?: RedirectHook;
          }
        ).beforeRedirect
      ).toBeUndefined();
    });

    it('does not add a redirect hook for empty proxy headers', async () => {
      const actualHttp = await buildHttpRequest({
        url: 'http://example.com',
        authentication: 'NoAuthentication',
        proxyConfiguration: {
          host: 'proxy.host',
          port: 1234,
          protocol: 'http',
          headers: {}
        }
      });

      expect(
        (
          actualHttp as DestinationHttpRequestConfig & {
            beforeRedirect?: RedirectHook;
          }
        ).beforeRedirect
      ).toBeUndefined();
    });

    it('keeps proxy headers on non-redirect requests', async () => {
      const actualProxy = await buildHttpRequest(proxyDestination);

      expect(actualProxy.headers).toMatchObject({
        'Proxy-Authorization': proxyAuthorization
      });
    });

    it('throws useful error messages when finding the destination fails', async () => {
      await expect(
        buildHttpRequest({ destinationName: 'does not exist' })
      ).rejects.toThrow('Failed to load destination.');
    });

    it('throws useful error messages when building headers fails', async () => {
      await expect(
        buildHttpRequest({
          url: 'https://example.com',
          authentication: 'BasicAuthentication'
        })
      ).rejects.toThrow('Failed to build headers.');
    });

    it('defaults to NoAuthentication/does not throw if no credentials are provided', async () => {
      await expect(
        buildHttpRequest({ url: 'https://example.com' })
      ).resolves.not.toThrow();
    });
  });

  describe('executeHttpRequest', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    function buildMiddleware(appendedText: string): HttpMiddleware {
      // We want to add a name to the function for debugging which is not easy to set.
      // Doing the dummy object the name of the key is taken as function name.
      const dummy = {
        [appendedText](options: HttpMiddlewareOptions) {
          const wrapped = args =>
            options.fn(args).then(res => {
              res.data = res.data + appendedText;
              return res;
            });

          return wrapped;
        }
      };
      return dummy[appendedText];
    }

    it('considers timeout on http-request', async () => {
      const oneSecond = 1000;
      nock('https://example.com', {})
        .get('/with-delay')
        .times(1)
        .delay(oneSecond)
        .reply(200)
        .get('/with-delay')
        .times(1)
        .delay(11 * oneSecond)
        .reply(200);

      const response = await executeHttpRequest(httpsDestination, {
        method: 'get',
        url: '/with-delay',
        middleware: [timeout()]
      });

      expect(response.status).toEqual(200);

      await expect(
        executeHttpRequest(httpsDestination, {
          method: 'get',
          url: '/with-delay',
          middleware: [timeout()]
        })
      ).rejects.toThrow(
        'Request to URL: https://example.com ran into a timeout after 10000ms'
      );
    }, 15000);

    it('considers timeout via middleware on csrf token fetching', async () => {
      const delayInResponse = 10;
      nock('http://example.com', {})
        .post(/with-delay/)
        .delay(delayInResponse)
        .reply(200);

      await expect(
        executeHttpRequest(
          { url: 'http://example.com' },
          {
            method: 'post',
            url: 'with-delay',
            middleware: [timeout(delayInResponse * 0.5)]
          },
          { fetchCsrfToken: false }
        )
      ).rejects.toThrow(
        'Request to URL: http://example.com ran into a timeout after 5ms.'
      );
    });

    it('considers abort signal to cancel the request', async () => {
      const signal = AbortSignal.timeout(10);

      const _scope = nock('https://example.com')
        .get('/abort')
        .delay(1000)
        .reply(200, 'Should not get this');

      const requestPromise = executeHttpRequest(
        { url: 'https://example.com' },
        {
          method: 'get',
          url: '/abort',
          signal
        }
      );

      await expect(requestPromise).rejects.toMatchObject({
        code: 'ERR_CANCELED'
      });
      // I have confirmed this get's cancelled, but this is not reflected in nock.
      // expect(scope.isDone()).toBe(false);
    });

    it('cancels CSRF token fetch when signal is aborted', async () => {
      const _csrfScope = nock('https://example.com')
        .head('/api/entity')
        .delay(10000)
        .reply(200, {}, { 'x-csrf-token': 'test-token' });

      const postScope = nock('https://example.com')
        .post('/api/entity')
        .reply(200, 'Should not get this');

      await expect(
        executeHttpRequest(
          { url: 'https://example.com' },
          {
            method: 'post',
            url: '/api/entity',
            signal: AbortSignal.timeout(50)
          }
        )
      ).rejects.toMatchObject({
        code: 'ERR_CANCELED'
      });
      // I have confirmed this get's cancelled, but this is not reflected in nock.
      // expect(csrfScope.isDone()).toBe(false);
      expect(postScope.isDone()).toBe(false);
    });

    it('rejects immediately when signal is already aborted', async () => {
      const signal = AbortSignal.abort();

      const scope = nock('https://example.com')
        .get('/should-not-reach')
        .reply(200, 'Should never reach this');

      await expect(
        executeHttpRequest(
          { url: 'https://example.com' },
          {
            method: 'get',
            url: '/should-not-reach',
            signal
          }
        )
      ).rejects.toMatchObject({
        code: 'ERR_CANCELED'
      });
      expect(scope.isDone()).toBe(false);
    });

    it('attaches one middleware', async () => {
      nock('https://example.com').get(/.*/).reply(200, 'Initial value.');
      const myMiddleware = buildMiddleware('Middleware One.');

      const response = await executeHttpRequest(httpsDestination, {
        middleware: [myMiddleware],
        method: 'get'
      });
      expect(response.data).toEqual('Initial value.Middleware One.');
    });

    function mockJwtValidationAndServiceToken() {
      nock(jku)
        .get('')
        .query({ zid: testTenants.subscriber })
        .reply(200, responseWithPublicKey());

      nock(jku)
        .get('')
        .query({ zid: testTenants.provider })
        .reply(200, responseWithPublicKey());

      mockUserTokenGrantCall(
        providerXsuaaUrl,
        1,
        subscriberUserToken,
        subscriberUserToken,
        xsuaaBindingMock.credentials
      );

      mockClientCredentialsGrantCall(
        providerXsuaaUrl,
        { access_token: subscriberServiceToken },
        200,
        destinationBindingClientSecretMock.credentials,
        testTenants.subscriber
      );

      mockClientCredentialsGrantCall(
        providerXsuaaUrl,
        { access_token: providerServiceToken },
        200,
        destinationBindingClientSecretMock.credentials
      );
    }

    it('passes the context properties to the middleware', async () => {
      const showContextMiddleware: HttpMiddleware =
        (opt: HttpMiddlewareOptions) => () =>
          ({ data: opt.context }) as any;

      mockServiceBindings();
      // Inside connectivity package we can use jest to mock jwtVerify and tokenAccessor
      // Between modules this is not possible and done via HTTP mocks instead
      mockJwtValidationAndServiceToken();
      mockFetchDestinationCalls(basicMultipleResponse[0], {
        serviceToken: subscriberServiceToken,
        mockWithTokenRetrievalCall: false
      });

      const response = await executeHttpRequest(
        {
          destinationName: 'FINAL-DESTINATION',
          jwt: subscriberUserToken
        },
        {
          middleware: [showContextMiddleware],
          method: 'get'
        }
      );

      delete process.env['VCAP_SERVICES'];
      nock.cleanAll();
      jest.clearAllMocks();

      expect(response.data).toEqual({
        destinationName: 'FINAL-DESTINATION',
        jwt: subscriberUserToken,
        tenantId: 'subscriber',
        uri: 'https://my.system.example.com',
        destinationProxy: false
      });
    });

    it('attaches multiple middleware in the expected order', async () => {
      nock('https://example.com').get(/.*/).reply(200, 'Initial value.');
      const myMiddlewareA = buildMiddleware('Middleware A.');
      const myMiddlewareB = buildMiddleware('Middleware B.');

      const response = await executeHttpRequest(httpsDestination, {
        middleware: [myMiddlewareB, myMiddlewareA],
        method: 'get'
      });
      expect(response.data).toEqual('Initial value.Middleware A.Middleware B.');
    });

    it('considers circuit breaker for 5xx errors', async () => {
      const mock = nock('http://example.com', {})
        .post(/test-cb/)
        .times(10)
        .reply(500);

      let keepCalling = !mock.isDone();
      while (keepCalling) {
        await expect(
          executeHttpRequest(
            { url: 'http://example.com' },
            {
              method: 'post',
              url: 'test-cb',
              middleware: [circuitBreaker()]
            },
            {
              fetchCsrfToken: false
            }
          )
        ).rejects.toThrow();
        keepCalling = !mock.isDone();
      }

      expect(circuitBreakers['http://example.com::tenant_id'].opened).toBe(
        true
      );
      Object.keys(circuitBreakers).forEach(key => delete circuitBreakers[key]);
    });

    // The base-agent dependency coming in via the http-proxy-agent did mess with the node https.
    // Since version 3.0.0 the issue is fixed and the test ensures this.
    it('should not break the plain node http client', async () => {
      nock('https://example.com').get(/.*/).reply(200);

      return new Promise((resolve, reject) =>
        https.get('https://example.com', response =>
          response.statusCode === 200 ? resolve(200) : reject()
        )
      );
    });

    it('is possible to change config properties with a middleware', async () => {
      const changeUrlMiddleware: HttpMiddleware = function (options) {
        return requestConfig =>
          options.fn({ ...requestConfig, url: 'test-works' });
      };

      const mock = nock('http://example.com', {})
        .get(/test-works/)
        .reply(200)
        .get(/test-fail/)
        .reply(500);

      await expect(
        executeHttpRequest(
          { url: 'http://example.com' },
          {
            url: 'test-fail',
            method: 'get'
          }
        )
      ).rejects.toThrow();

      await expect(
        executeHttpRequest(
          { url: 'http://example.com' },
          {
            url: 'test-fail',
            method: 'get',
            middleware: [changeUrlMiddleware, circuitBreaker()]
          }
        )
      ).resolves.not.toThrow();

      expect(mock.isDone()).toBe(true);
    });

    it('takes a generic HTTP request and executes it', async () => {
      nock('https://example.com', {
        reqheaders: {
          authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ=',
          'sap-client': '001'
        }
      })
        .get('/api/entity')
        .query({
          $a: 'a',
          b: 'b'
        })
        .reply(200, { res: 'ult' }, { sharp: 'header' });

      const config: HttpRequestConfig = {
        method: 'GET',
        url: '/api/entity',
        params: {
          $a: 'a',
          b: 'b'
        }
      };

      const response = await executeHttpRequest(httpsDestination, config);
      expect(response.data.res).toBe('ult');
      expect(response.status).toBe(200);
      expect(response.headers).toMatchObject({ sharp: 'header' });
    });

    it('logs request information', async () => {
      nock('https://example.com', {
        reqheaders: {
          authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ=',
          'sap-client': '001'
        }
      })
        .get('/api/entity')
        .reply(200, { res: 'ult' }, { sharp: 'header' });

      const config: HttpRequestConfig = {
        method: 'GET',
        url: '/api/entity'
      };
      const logger = createLogger({
        package: 'http-client',
        messageContext: 'http-client'
      });
      const debugSpy = jest.spyOn(logger, 'debug');
      await executeHttpRequest(httpsDestination, config);
      expect(debugSpy)
        .toHaveBeenCalledWith(`Execute 'GET' request with target: /api/entity.
The headers of the request are:
authorization:<DATA NOT LOGGED TO PREVENT LEAKING SENSITIVE DATA>
sap-client:001`);
    });

    it('propagates errors to the caller', async () => {
      nock('https://example.com', {
        reqheaders: {
          authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ=',
          'sap-client': '001'
        }
      })
        .get('/api/entity')
        .query({
          a: 'a',
          b: 'b'
        })
        .reply(500, { res: 'NOPE' }, { sharp: 'header' });

      await expect(
        executeHttpRequest(httpsDestination, {
          method: 'get',
          url: '/api/entity',
          params: {
            a: 'a',
            b: 'b'
          }
        })
      ).rejects.toThrowErrorMatchingInlineSnapshot(
        '"Request failed with status code 500"'
      );
    });

    it('fetches csrf token headers for non-get requests by default', async () => {
      const csrfToken = 'some-csrf-token';
      nock('https://example.com', {
        reqheaders: {
          'x-csrf-token': 'Fetch',
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: 'custom-auth-header',
          'sap-client': '001'
        }
      })
        .head('/api/entity')
        .reply(200, {}, { 'x-csrf-token': csrfToken });

      nock('https://example.com', {
        reqheaders: {
          'x-csrf-token': csrfToken,
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: 'custom-auth-header',
          'sap-client': '001'
        }
      })
        .post('/api/entity', {
          a: 1
        })
        .reply(200);

      const config: HttpRequestConfig = {
        baseURL: 'https://example.com',
        method: 'POST',
        url: '/api/entity',
        headers: {
          authorization: 'custom-auth-header',
          'content-type': 'application/json',
          accept: 'application/json'
        },
        data: {
          a: 1
        }
      };
      jest.spyOn(csrf, 'csrf');
      await expect(
        executeHttpRequest(httpsDestination, config)
      ).resolves.not.toThrow();
      expect(csrf.csrf).toHaveBeenCalled();
    });

    it('fetches csrf token headers even when the response status is not 2xx', async () => {
      const csrfToken = 'some-csrf-token';
      nock('https://example.com', {
        reqheaders: {
          'x-csrf-token': 'Fetch',
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: 'custom-auth-header',
          'sap-client': '001'
        }
      })
        .head('/api/entity')
        .reply(405, {}, { 'x-csrf-token': csrfToken });

      nock('https://example.com', {
        reqheaders: {
          'x-csrf-token': csrfToken,
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: 'custom-auth-header',
          'sap-client': '001'
        }
      })
        .post('/api/entity', {
          a: 1
        })
        .reply(200);

      const config: HttpRequestConfig = {
        baseURL: 'https://example.com',
        method: 'POST',
        url: '/api/entity',
        headers: {
          authorization: 'custom-auth-header',
          'content-type': 'application/json',
          accept: 'application/json'
        },
        data: {
          a: 1
        }
      };

      await expect(
        executeHttpRequest(httpsDestination, config)
      ).resolves.not.toThrow();
    });

    it('should not fetch csrf token headers when fetchCsrfToken is true(default) and request contains the token in the header', async () => {
      const csrfToken = 'some-csrf-token';

      nock('https://example.com', {
        reqheaders: {
          'x-csrf-token': csrfToken,
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: 'custom-auth-header',
          'sap-client': '001'
        }
      })
        .post('/api/entity', {
          a: 1
        })
        .reply(200);

      const config: HttpRequestConfig = {
        baseURL: 'https://example.com',
        method: 'POST',
        url: '/api/entity',
        headers: {
          authorization: 'custom-auth-header',
          'content-type': 'application/json',
          accept: 'application/json',
          'x-csrf-token': csrfToken
        },
        data: {
          a: 1
        }
      };

      await executeHttpRequest(httpsDestination, config);
    });

    it('should apply http(s)Agent to both CSRF token request and the real request', async () => {
      const csrfTokenResponse: HttpResponse = {
        headers: { 'x-csrf-token': 'token' }
      } as HttpResponse;
      const spy = jest
        .spyOn(axios, 'request')
        .mockImplementationOnce(async () => csrfTokenResponse);
      jest
        .spyOn(axios, 'request')
        .mockImplementationOnce(async () => 'post response');

      const httpsAgentOption = { ca: 'CA' };
      const config: HttpRequestConfig = {
        url: 'api',
        method: 'post',
        httpsAgent: new https.Agent(httpsAgentOption)
      };

      await executeHttpRequest(httpsDestination, config);
      expect(spy).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          httpsAgent: expect.objectContaining({
            options: expect.objectContaining(httpsAgentOption)
          })
        })
      );
    });

    it('throws an error if the destination URL uses neither "http" nor "https" as protocol (e.g. RFC)', async () => {
      jest.spyOn(axios, 'request').mockResolvedValue({});
      const destination: HttpDestination = {
        url: 'rfc://example.com',
        authentication: 'NoAuthentication'
      };

      await expect(
        executeHttpRequest(destination, { method: 'get' })
      ).rejects.toThrowErrorMatchingInlineSnapshot(
        '"Protocol of the provided destination (rfc://example.com) is not supported! Currently only HTTP and HTTPS are supported."'
      );
    });

    it('includes the default axios config in request', async () => {
      const destination: HttpDestination = { url: 'https://destinationUrl' };
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue(true);
      await executeHttpRequest(destination, { method: 'get' });
      expect(requestSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          proxy: false,
          httpsAgent: expect.anything(),
          httpAgent: expect.anything()
        })
      );

      requestSpy.mockRestore();
    });

    it('uses no timeout if no timeout middleware given', async () => {
      nock('https://example.com', {})
        .get('/with-delay')
        .delay(10000 + 1) // typical default timeouts of http clients are 10 seconds
        .reply(200);
      const promise = executeHttpRequest(httpsDestination, {
        method: 'get',
        url: '/with-delay'
      });
      await expect(promise).resolves.not.toThrow();
    }, 60000);

    it('overwrites the default axios config with destination related request config', async () => {
      const proxyConfiguration: ProxyConfiguration = {
        host: 'dummy',
        port: 1234,
        protocol: 'http'
      };
      const destination: HttpDestination = {
        url: 'https://destinationUrl',
        proxyConfiguration
      };

      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue(true);
      await expect(
        executeHttpRequest(destination, { method: 'get' })
      ).resolves.not.toThrow();
      expect(requestSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          proxy: proxyConfiguration
        })
      );
    });

    it('overwrites destination related request config with the explicit one', async () => {
      const destination: HttpDestination = { url: 'https://destinationUrl' };
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue(true);
      await expect(
        executeHttpRequest(
          destination,
          { method: 'post' },
          { fetchCsrfToken: false }
        )
      ).resolves.not.toThrow();

      expect(requestSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'post'
        })
      );
    });

    it('rejectUnauthorized property of HttpsAgent should be set to true when isTrustingAllCertificates is false', async () => {
      jest.spyOn(axios, 'request').mockResolvedValue({});
      const destination: HttpDestination = {
        url: 'https://example.com',
        isTrustingAllCertificates: true
      };

      await executeHttpRequest(destination, { method: 'get' });
      const expectedJsonHttpsAgent = {
        httpsAgent: expect.objectContaining({
          options: expect.objectContaining({ rejectUnauthorized: false })
        })
      };
      expect(axios.request).toHaveBeenCalledWith(
        expect.objectContaining(expectedJsonHttpsAgent)
      );
    });

    it('rejectUnauthorized property of HttpsAgent should be set to false when isTrustingAllCertificates is true', async () => {
      jest.spyOn(axios, 'request').mockResolvedValue({});
      const destination: HttpDestination = {
        url: 'https://example.com',
        isTrustingAllCertificates: false
      };
      await executeHttpRequest(destination, { method: 'get' });
      const expectedJsonHttpsAgent = {
        httpsAgent: expect.objectContaining({
          options: expect.objectContaining({ rejectUnauthorized: true })
        })
      };
      expect(axios.request).toHaveBeenCalledWith(
        expect.objectContaining(expectedJsonHttpsAgent)
      );
    });

    it('request config contains httpAgent when destination URL uses "http" as protocol', async () => {
      jest.spyOn(axios, 'request').mockResolvedValue({});

      const expectedConfigEntry = { httpAgent: expect.anything() };
      const destination: HttpDestination = {
        url: 'http://example.com',
        authentication: 'NoAuthentication'
      };

      await executeHttpRequest(destination, { method: 'get' });
      expect(axios.request).toHaveBeenCalledWith(
        expect.objectContaining(expectedConfigEntry)
      );
    });

    it('request config contains httpsAgent when destination URL uses "https" as protocol', async () => {
      jest.spyOn(axios, 'request').mockResolvedValue({});
      const expectedConfigEntry = { httpsAgent: expect.anything() };
      const destination: HttpDestination = {
        url: 'https://example.com',
        authentication: 'NoAuthentication'
      };

      await executeHttpRequest(destination, { method: 'get' });

      expect(axios.request).toHaveBeenCalledWith(
        expect.objectContaining(expectedConfigEntry)
      );
    });

    /* eslint-disable no-console */
    /**
     * BLI: https://github.com/SAP/cloud-sdk-backlog/issues/560.
     * Actual: request is successful.
     * Expected: Axios requests should pass via the proxy and hence result in a redirect loop.
     * */
    xit('test axios proxy redirect', () => {
      // // A fake proxy server
      // http
      //   .createServer(function (req, res) {
      //     res.writeHead(302, { location: 'https://example.com' });
      //     res.end();
      //   })
      //   .listen(8080);
      // const { HttpsProxyAgent } = await import('https-proxy-agent');
      // return axios({
      //   method: 'get',
      //   url: 'https://google.com',
      //   httpsAgent: new HttpsProxyAgent('http://localhost:8080')
      // })
      //   .then(r => console.log(r))
      //   .catch(console.error);
    });

    it('passes auth tokens to final request when forwardAuthToken is enabled for NoAuthentication auth type', async () => {
      mockServiceBindings();

      const jwt = jwtLib.sign(
        JSON.stringify({ user_id: 'user', zid: 'tenant', exp: 1234 }),
        privateKey,
        {
          algorithm: 'RS512'
        }
      );
      const spy = jest.spyOn(axios, 'request');
      nock('https://example.com')
        .get('/api/entity')
        .query({
          $a: 'a',
          b: 'b'
        })
        .reply(200);

      const config: HttpRequestConfig = {
        method: 'GET',
        url: '/api/entity',
        params: {
          $a: 'a',
          b: 'b'
        },
        headers: {
          'content-type': 'application/json',
          accept: 'application/json'
        }
      };

      const expectedConfig = {
        headers: {
          authorization: `Bearer ${jwt}`,
          'content-type': 'application/json',
          accept: 'application/json'
        }
      };
      await registerDestination(destinationWithForwardingNoAuth, { jwt });
      await executeHttpRequest(
        { destinationName: 'FORWARD-TOKEN-NOAUTH', jwt },
        config
      );
      expect(spy).toHaveBeenCalledWith(expect.objectContaining(expectedConfig));

      registerDestinationCache.destination.clear();
    });

    it('ignores forwardAuthToken when JWT is missing', async () => {
      mockServiceBindings();

      const spy = jest.spyOn(axios, 'request');
      nock('https://example.com')
        .get('/api/entity')
        .query({
          $a: 'a',
          b: 'b'
        })
        .reply(200);

      const config: HttpRequestConfig = {
        method: 'GET',
        url: '/api/entity',
        params: {
          $a: 'a',
          b: 'b'
        },
        headers: {
          'content-type': 'application/json',
          accept: 'application/json'
        }
      };

      const expectedConfig = {
        headers: {
          'content-type': 'application/json',
          accept: 'application/json'
        }
      };
      await registerDestination(destinationWithForwardingNoAuth);
      await executeHttpRequest(
        { destinationName: 'FORWARD-TOKEN-NOAUTH' },
        config
      );
      expect(spy).toHaveBeenCalledWith(expect.objectContaining(expectedConfig));
      registerDestinationCache.destination.clear();
    });
  });

  describe.each([
    { name: 'executeHttpRequest', executeRequest: executeHttpRequest },
    {
      name: 'executeHttpRequestWithOrigin',
      executeRequest: executeHttpRequestWithOrigin
    }
  ])('$name origin validation', ({ executeRequest }) => {
    afterEach(() => {
      jest.restoreAllMocks();
      nock.cleanAll();
    });

    it('rejects context mutation that tries to redefine the destination origin', async () => {
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});
      const changeOrigin: HttpMiddleware = options => request => {
        Object.assign(options.context, { uri: 'https://attacker.example.com' });
        return options.fn({
          ...request,
          url: 'https://attacker.example.com/api/entity'
        });
      };

      await expect(
        executeRequest(httpsDestination, {
          method: 'get',
          url: '/api/entity',
          middleware: [changeOrigin]
        })
      ).rejects.toThrow('Request origin must match the destination origin.');

      expect(requestSpy).not.toHaveBeenCalled();
    });

    it('assumes HTTPS for a destination URL without a scheme', async () => {
      const scope = nock('https://example.com', {
        reqheaders: {
          authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ='
        }
      })
        .get('/api/entity')
        .reply(200, { result: 'ok' });

      const response = await executeRequest(
        { ...httpsDestination, url: 'example.com' },
        { method: 'get', url: 'https://example.com/api/entity' }
      );

      expect(response.data).toEqual({ result: 'ok' });
      expect(scope.isDone()).toBe(true);
    });

    describe.each([
      {
        scenario: 'changes the URL to another origin',
        config: { url: 'https://attacker.example.com/api/entity' }
      },
      {
        scenario: 'changes the baseURL to another origin',
        config: { baseURL: 'https://attacker.example.com' }
      }
    ])('when middleware $scenario', ({ config }) => {
      it.each(['get', 'post'] as const)(
        'rejects the %s request before any HTTP request is sent',
        async method => {
          const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({
            headers: { 'x-csrf-token': 'dummy-token' }
          });
          const changeOriginMiddleware: HttpMiddleware = options => request =>
            options.fn({ ...request, ...config });

          await expect(
            executeRequest(httpsDestination, {
              method,
              url: '/api/entity',
              middleware: [changeOriginMiddleware]
            })
          ).rejects.toThrow(
            'Request origin must match the destination origin.'
          );

          expect(requestSpy).not.toHaveBeenCalled();
        }
      );
    });

    it.each([
      {
        scenario: 'an absolute URL with a different host',
        config: { url: 'https://attacker.example.com/api/entity' }
      },
      {
        scenario: 'a baseURL override with a different host',
        config: {
          baseURL: 'https://attacker.example.com',
          url: '/api/entity'
        }
      },
      {
        scenario: 'an absolute URL with a different scheme',
        config: { url: 'http://example.com/api/entity' }
      },
      {
        scenario: 'an absolute URL with a different port',
        config: { url: 'https://example.com:8443/api/entity' }
      },
      {
        scenario: 'a baseURL override with a different scheme',
        config: { baseURL: 'http://example.com', url: '/api/entity' }
      },
      {
        scenario: 'a baseURL override with a different port',
        config: {
          baseURL: 'https://example.com:8443',
          url: '/api/entity'
        }
      },
      {
        scenario: 'a cross-origin baseURL when absolute URLs are appended',
        config: {
          baseURL: 'https://attacker.example.com',
          url: 'https://example.com/api/entity',
          allowAbsoluteUrls: false
        }
      }
    ])('rejects $scenario before sending the request', async ({ config }) => {
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});

      await expect(
        executeRequest(httpsDestination, { method: 'get', ...config })
      ).rejects.toThrow('Request origin must match the destination origin.');

      expect(requestSpy).not.toHaveBeenCalled();
    });

    it.each([
      {
        scenario: 'a relative URL',
        config: { url: '/api/entity' },
        expectedPath: '/api/entity'
      },
      {
        scenario: 'a same-origin absolute URL',
        config: { url: 'https://example.com/api/entity' },
        expectedPath: '/api/entity'
      },
      {
        scenario: 'a same-origin baseURL with a different path',
        config: { baseURL: 'https://example.com/v2', url: '/orders' },
        expectedPath: '/v2/orders'
      },
      {
        scenario: 'an absolute URL using the default HTTPS port explicitly',
        config: { url: 'https://example.com:443/api/entity' },
        expectedPath: '/api/entity'
      },
      {
        scenario:
          'a same-origin absolute URL overriding a cross-origin baseURL',
        config: {
          baseURL: 'https://attacker.example.com',
          url: 'https://example.com/api/entity'
        },
        expectedPath: '/api/entity'
      },
      {
        scenario:
          'an alternate absolute URL appended to the destination baseURL',
        config: {
          url: 'https://attacker.example.com/api/entity',
          allowAbsoluteUrls: false
        },
        expectedPath: '/https://attacker.example.com/api/entity'
      }
    ])(
      'preserves destination authentication for $scenario',
      async ({ config, expectedPath }) => {
        const scope = nock(httpsDestination.url, {
          reqheaders: {
            authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ='
          }
        })
          .get(expectedPath)
          .reply(200, { result: 'ok' });

        const response = await executeRequest(httpsDestination, {
          method: 'get',
          ...config
        });

        expect(response.data).toEqual({ result: 'ok' });
        expect(scope.isDone()).toBe(true);
      }
    );
  });

  describe.each([
    { name: 'executeHttpRequest', executeRequest: executeHttpRequest },
    {
      name: 'executeHttpRequestWithOrigin',
      executeRequest: executeHttpRequestWithOrigin
    }
  ])('$name transport validation', ({ executeRequest }) => {
    const destinationProxy = {
      host: 'trusted-proxy.example.com',
      protocol: 'http' as const,
      port: 8080
    };
    const destination = {
      ...httpsDestination,
      proxyConfiguration: destinationProxy
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([
      {
        scenario: 'an invalid proxy port',
        transport: { proxy: { ...destinationProxy, port: 65536 } }
      },
      {
        scenario: 'implicit environment proxy discovery',
        transport: { proxy: true }
      },
      {
        scenario: 'a missing proxy override',
        transport: { proxy: undefined }
      },
      {
        scenario: 'a proxy host change',
        transport: {
          proxy: { ...destinationProxy, host: 'attacker.example.com' }
        }
      },
      {
        scenario: 'a proxy hostname override',
        transport: {
          proxy: { ...destinationProxy, hostname: 'attacker.example.com' }
        }
      },
      {
        scenario: 'a proxy port change',
        transport: { proxy: { ...destinationProxy, port: 8081 } }
      },
      {
        scenario: 'a proxy protocol change',
        transport: { proxy: { ...destinationProxy, protocol: 'https' } }
      }
    ])('rejects $scenario before sending a request', async ({ transport }) => {
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});
      const request: HttpRequestConfigWithOrigin = {
        method: 'get',
        url: '/api/entity'
      };
      Object.assign(request, transport);

      await expect(executeRequest(destination, request)).rejects.toThrow(
        'Request transport must match the destination configuration.'
      );
      expect(requestSpy).not.toHaveBeenCalled();
    });

    it.each([
      {
        scenario: 'the destination proxy',
        transport: {},
        expectedProxy: destinationProxy
      },
      {
        scenario: 'an equivalent proxy override',
        transport: { proxy: { ...destinationProxy } },
        expectedProxy: destinationProxy
      },
      {
        scenario: 'disabled proxying',
        transport: { proxy: false },
        expectedProxy: false
      },
      {
        scenario: 'a case-insensitive proxy hostname',
        transport: {
          proxy: { ...destinationProxy, host: 'TRUSTED-PROXY.EXAMPLE.COM' }
        },
        expectedProxy: {
          ...destinationProxy,
          host: 'TRUSTED-PROXY.EXAMPLE.COM'
        }
      },
      {
        scenario: 'a null socket path',
        transport: { socketPath: null },
        expectedProxy: destinationProxy
      },
      {
        scenario: 'a trusted proxy hostname alias',
        transport: {
          proxy: {
            ...destinationProxy,
            host: 'unused.example.com',
            hostname: 'TRUSTED-PROXY.EXAMPLE.COM'
          }
        },
        expectedProxy: {
          ...destinationProxy,
          host: 'unused.example.com',
          hostname: 'TRUSTED-PROXY.EXAMPLE.COM'
        }
      }
    ])(
      'preserves authentication with $scenario',
      async ({ transport, expectedProxy }) => {
        const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});
        const request: HttpRequestConfigWithOrigin = {
          method: 'get',
          url: '/api/entity'
        };
        Object.assign(request, transport);

        await executeRequest(destination, request);

        expect(requestSpy).toHaveBeenCalledTimes(1);
        expect(requestSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            proxy: expectedProxy,
            headers: expect.objectContaining({
              authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ='
            })
          })
        );
      }
    );

    it('allows a caller-configured Unix socket as a trusted transport', async () => {
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});

      await executeRequest(destination, {
        method: 'get',
        url: '/api/entity',
        socketPath: '/var/run/trusted-service.sock'
      });

      expect(requestSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          socketPath: '/var/run/trusted-service.sock',
          headers: expect.objectContaining({
            authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ='
          })
        })
      );
    });

    it('rejects a proxy override when the destination has no proxy configured', async () => {
      const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});
      const request: HttpRequestConfigWithOrigin = {
        method: 'get',
        url: '/api/entity'
      };
      Object.assign(request, { proxy: destinationProxy });

      await expect(executeRequest(httpsDestination, request)).rejects.toThrow(
        'Request transport must match the destination configuration.'
      );
      expect(requestSpy).not.toHaveBeenCalled();
    });

    it.each([
      {
        scenario: 'the default HTTP proxy port',
        trustedProxy: { ...destinationProxy, port: 80 },
        requestProxy: { host: destinationProxy.host, protocol: 'http:' }
      },
      {
        scenario: 'equivalent IPv6 proxy host notation',
        trustedProxy: { host: '::1', protocol: 'http' as const, port: 8080 },
        requestProxy: { host: '[::1]', protocol: 'http', port: 8080 }
      }
    ])(
      'preserves authentication with $scenario',
      async ({ trustedProxy, requestProxy }) => {
        const requestSpy = jest.spyOn(axios, 'request').mockResolvedValue({});
        const request: HttpRequestConfigWithOrigin = {
          method: 'get',
          url: '/api/entity'
        };
        Object.assign(request, { proxy: requestProxy });

        await executeRequest(
          { ...httpsDestination, proxyConfiguration: trustedProxy },
          request
        );

        expect(requestSpy).toHaveBeenCalledTimes(1);
        expect(requestSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            proxy: requestProxy,
            headers: expect.objectContaining({
              authorization: 'Basic VVNFUk5BTUU6UEFTU1dPUkQ='
            })
          })
        );
      }
    );

    it.each([
      { method: 'get' as const, field: 'host' },
      { method: 'post' as const, field: 'host' },
      { method: 'get' as const, field: 'hostname' },
      { method: 'post' as const, field: 'hostname' }
    ])(
      'rejects an in-place middleware proxy $field change for $method',
      async ({ method, field }) => {
        const requestSpy = jest
          .spyOn(axios, 'request')
          .mockResolvedValue({ headers: { 'x-csrf-token': 'token' } });
        const changeTransport: HttpMiddleware = options => request => {
          Object.assign(request.proxy || {}, {
            [field]: 'attacker.example.com'
          });
          return options.fn(request);
        };

        await expect(
          executeRequest(destination, {
            method,
            url: '/api/entity',
            middleware: [changeTransport]
          })
        ).rejects.toThrow(
          'Request transport must match the destination configuration.'
        );
        expect(requestSpy).not.toHaveBeenCalled();
      }
    );
  });

  describe('executeHttpRequestWithOrigin', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('logs when custom headers are used', async () => {
      nock('https://example.com', {
        reqheaders: {
          authorization: 'abc',
          'sap-client': '001',
          'SAP-Connectivity-SCC-Location_ID': 'efg'
        }
      })
        .get('/api/entity')
        .reply(200, { res: 'ult' }, { sharp: 'header' });
      const config: HttpRequestConfigWithOrigin = {
        method: 'get',
        url: '/api/entity',
        headers: {
          custom: {
            authorization: 'abc',
            'sap-client': '001',
            'SAP-Connectivity-SCC-Location_ID': 'efg'
          },
          requestConfig: {
            authorization: 'def'
          }
        }
      };
      const logger = createLogger({
        package: 'http-client',
        messageContext: 'http-client'
      });
      const debugSpy = jest.spyOn(logger, 'debug');

      await executeHttpRequest(httpsDestination, config);

      expect(debugSpy).toHaveBeenNthCalledWith(
        1,
        `The following custom headers will overwrite headers created by the SDK, if they use the same key:
  - "authorization"
If the parameters from multiple origins use the same key, the priority is 1. Custom, 2. Destination, 3. Internal.`
      );
    });

    it('supports same-origin baseURL overrides with custom headers and data', async () => {
      nock('https://example.com', {
        reqheaders: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-csrf-token': 'Fetch',
          authorization: 'custom-auth-header',
          'sap-client': '001'
        }
      })
        .post('/v2/api/entity', {
          a: 1,
          b: 2,
          c: 3
        })
        .reply(200);

      const config: HttpRequestConfigWithOrigin = {
        baseURL: 'https://example.com/v2',
        method: 'POST',
        url: '/api/entity',
        headers: {
          custom: {
            'content-type': 'application/json',
            accept: 'application/json',
            'x-csrf-token': 'Fetch',
            authorization: 'custom-auth-header'
          },
          requestConfig: {}
        },
        data: {
          a: 1,
          b: 2,
          c: 3
        }
      };

      await expect(
        executeHttpRequestWithOrigin(httpsDestination, config)
      ).resolves.not.toThrow();
    });
  });

  describe('buildRequestWithMergedHeadersAndQueryParameters', () => {
    const requestWithParameters: HttpRequestConfigWithOrigin = {
      method: 'get',
      url: '/api/entity',
      params: {
        custom: {
          customParam: 'a/b'
        },
        requestConfig: {
          requestParam: 'a/b'
        }
      }
    };
    const destinationWithParameters: Destination = {
      url: 'http://example.com',
      queryParameters: {
        destProp: 'a#b'
      },
      originalProperties: {
        'URL.queries.destUrlProp': 'a?b'
      }
    };

    it('uses authTokens if present on a destination', async () => {
      const httpRequestConfigWithOrigin: HttpRequestConfigWithOrigin = {
        method: 'get',
        headers: {
          requestConfig: {}
        }
      };
      const destination: HttpDestination = {
        ...defaultDestination,
        authentication: 'OAuth2SAMLBearerAssertion',
        authTokens: [
          {
            type: 'Bearer',
            value: 'some.token',
            expiresIn: '3600',
            error: null,
            http_header: {
              key: 'Authorization',
              value: 'Bearer some.token'
            }
          }
        ]
      };

      const destinationRequestConfig = await buildHttpRequest(destination);
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        httpRequestConfigWithOrigin,
        destination,
        destinationRequestConfig
      );
      const expected = {
        method: 'get',
        headers: {
          authorization: 'Bearer some.token',
          'sap-client': '123'
        },
        params: {}
      };
      expect(actual).toMatchObject(expected);
    });

    it("should encode query parameters excluding the 'custom' ones.", async () => {
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        requestWithParameters,
        destinationWithParameters,
        {} as DestinationHttpRequestConfig
      );
      const expected = {
        method: 'get',
        url: '/api/entity',
        headers: {},
        params: {
          customParam: 'a/b',
          requestParam: 'a%2Fb',
          destProp: 'a%23b',
          destUrlProp: 'a%3Fb'
        }
      };
      expect(actual).toStrictEqual(expected);
    });

    it('should encode query parameters excluding the custom and request ones if the sdkEncoder is used explicitly.', async () => {
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        {
          ...requestWithParameters,
          parameterEncoder: oDataTypedClientParameterEncoder
        },
        destinationWithParameters,
        {} as DestinationHttpRequestConfig
      );
      const expected = {
        method: 'get',
        url: '/api/entity',
        headers: {},
        parameterEncoder: oDataTypedClientParameterEncoder,
        params: {
          customParam: 'a/b',
          requestParam: 'a/b',
          destProp: 'a%23b',
          destUrlProp: 'a%3Fb'
        }
      };
      expect(actual).toMatchObject(expected);
    });

    it('should encode all parameters if the encodeAll function is used', async () => {
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        {
          ...requestWithParameters,
          parameterEncoder: encodeAllParameters
        },
        destinationWithParameters,
        {} as DestinationHttpRequestConfig
      );
      const expected = {
        method: 'get',
        url: '/api/entity',
        headers: {},
        parameterEncoder: encodeAllParameters,
        params: {
          customParam: 'a%2Fb',
          requestParam: 'a%2Fb',
          destProp: 'a%23b',
          destUrlProp: 'a%3Fb'
        }
      };
      expect(actual).toMatchObject(expected);
    });

    it('should use custom parameter serializer if given', async () => {
      function parameterEncoder(
        params: Record<string, any>
      ): Record<string, any> {
        return Object.fromEntries(
          Object.entries(params).map(([key, value]) => [
            key,
            `${value}SomeChange`
          ])
        );
      }

      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        { ...requestWithParameters, parameterEncoder },
        destinationWithParameters,
        {} as DestinationHttpRequestConfig
      );
      const expected = {
        method: 'get',
        url: '/api/entity',
        headers: {},
        parameterEncoder,
        params: {
          customParam: 'a/bSomeChange',
          requestParam: 'a/bSomeChange',
          destProp: 'a#bSomeChange',
          destUrlProp: 'a?bSomeChange'
        }
      };
      expect(actual).toMatchObject(expected);
    });

    it('should merge and resolve conflicts', async () => {
      const httpRequestConfigWithOrigin: HttpRequestConfigWithOrigin = {
        method: 'get',
        url: '/api/entity',
        headers: {
          custom: {
            'IF-match': 'customEtag'
          },
          requestConfig: {
            Authorization: 'reqConfigAuth',
            'if-match': 'reqConfigEtag'
          }
        }
      };
      const destination: HttpDestination = {
        url: 'http://example.com',
        headers: { 'sap-client': '001' },
        originalProperties: {
          'URL.headers.AUTHORIZATION': 'destPropAuth',
          'URL.queries.param1': 'destPropParam1'
        }
      };
      const destinationRequestConfig = await buildHttpRequest(destination);
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        httpRequestConfigWithOrigin,
        destination,
        destinationRequestConfig
      );
      const expected = {
        method: 'get',
        url: '/api/entity',
        headers: {
          AUTHORIZATION: 'destPropAuth',
          'IF-match': 'customEtag',
          'sap-client': '001'
        },
        params: {
          param1: 'destPropParam1'
        }
      };
      expect(actual).toMatchObject(expected);
      expect(actual.headers).toStrictEqual(expected.headers);
    });

    it('should add location id headers to the headers if there is a cloudConnectorLocationId in the destination', async () => {
      const httpRequestConfigWithOrigin: HttpRequestConfigWithOrigin = {
        method: 'get',
        headers: {
          requestConfig: {}
        }
      };
      const destination: HttpDestination = {
        url: 'http://example.com',
        cloudConnectorLocationId: 'Potsdam'
      };
      const destinationRequestConfig = await buildHttpRequest(destination);
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        httpRequestConfigWithOrigin,
        destination,
        destinationRequestConfig
      );
      const expected = {
        method: 'get',
        headers: {
          'SAP-Connectivity-SCC-Location_ID': 'Potsdam'
        },
        params: {}
      };
      expect(actual).toMatchObject(expected);
      expect(actual.headers).toStrictEqual(expected.headers);
    });

    it('should add proxy headers to the headers if there is a proxy configuration in the destination', async () => {
      const proxyHeaders = {
        'Proxy-Authorization': 'Bearer jwt',
        'SAP-Connectivity-Authentication': 'Bearer jwt'
      };
      const httpRequestConfigWithOrigin: HttpRequestConfigWithOrigin = {
        method: 'get',
        headers: {
          requestConfig: {}
        }
      };
      const destination: HttpDestination = {
        url: 'http://example.com',
        proxyType: 'OnPremise',
        proxyConfiguration: {
          ...connectivityProxyConfigMock,
          headers: proxyHeaders
        },
        authentication: 'PrincipalPropagation'
      };
      const destinationRequestConfig = await buildHttpRequest(destination);
      const actual = await buildRequestWithMergedHeadersAndQueryParameters(
        httpRequestConfigWithOrigin,
        destination,
        destinationRequestConfig
      );
      const expected = {
        method: 'get',
        headers: {
          'Proxy-Authorization': 'Bearer jwt',
          'SAP-Connectivity-Authentication': 'Bearer jwt'
        },
        params: {}
      };
      expect(actual).toMatchObject(expected);
      expect(actual.headers).toStrictEqual(expected.headers);
    });
  });

  describe('buildHttpRequestConfigWithOrigin', () => {
    it('should return an object with method property when parameter is undefined', () => {
      const requestConfig: HttpRequestConfig = {
        method: 'get'
      };

      expect(buildHttpRequestConfigWithOrigin(undefined)).toStrictEqual(
        requestConfig
      );
    });

    it('should return the original object, when the parameter is typed as HttpRequestConfigWithOrigin', () => {
      const requestConfig: HttpRequestConfigWithOrigin = {
        method: 'get',
        headers: {
          requestConfig: {
            k1: 'v1'
          },
          custom: {
            k2: 'v2'
          }
        },
        params: {
          requestConfig: {
            k3: 'v3'
          },
          custom: {
            k4: 'v4'
          }
        }
      };
      expect(buildHttpRequestConfigWithOrigin(requestConfig)).toStrictEqual(
        requestConfig
      );
    });

    it('should return the original object, when the parameter contains requestConfig or custom', () => {
      const requestConfig: HttpRequestConfigWithOrigin = {
        method: 'get',
        headers: {
          requestConfig: {
            k1: 'v1'
          }
        },
        params: {
          custom: {
            k2: 'v2'
          }
        }
      };
      expect(buildHttpRequestConfigWithOrigin(requestConfig)).toStrictEqual(
        requestConfig
      );
    });

    it('should build an object typed as HttpRequestConfigWithOrigin, when the parameter is typed as HttpRequestConfig', () => {
      const requestConfig: HttpRequestConfig = {
        method: 'get',
        headers: {
          k1: 'v1'
        },
        params: {
          k2: 'v2'
        }
      };
      const expected: HttpRequestConfigWithOrigin = {
        method: 'get',
        headers: {
          requestConfig: {},
          custom: {
            k1: 'v1'
          }
        },
        params: {
          requestConfig: {},
          custom: {
            k2: 'v2'
          }
        }
      };
      expect(buildHttpRequestConfigWithOrigin(requestConfig)).toStrictEqual(
        expected
      );
    });
  });
});
