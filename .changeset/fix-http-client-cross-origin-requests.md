---
'@sap-cloud-sdk/http-client': minor
---

[Fixed Issue] Prevent URL and proxy overrides from forwarding destination credentials or user JWTs
to unrelated endpoints. Validate the effective URL origin and destination proxy before and after
middleware, including default and custom CSRF fetching.

[Compatibility Note] `executeHttpRequest()` and `executeHttpRequestWithOrigin()` now reject
cross-origin `url`/`baseURL` overrides, cross-origin custom CSRF URLs, and unrelated proxy overrides.
Same-origin customization, destination-configured proxies, and `proxy: false` remain supported.
For another server, use a destination configured for it. For a separate CSRF service, fetch its token
with its own destination, supply it explicitly, and disable automatic CSRF fetching; the business
service must accept that token.

Socket paths, custom adapters, transports, agents, and networking middleware remain trusted
application configuration and can bypass URL-based origin checks.

**Redirect decision:** redirect behavior is unchanged. Protection is deferred to separate work
because Axios's Node HTTP and Fetch adapters handle redirects differently; `beforeRedirect` does
not protect the built-in Fetch adapter. This fix validates configured request targets, not subsequent
redirect targets. A same-origin request can still redirect cross-origin and forward custom secret
headers. For the Node HTTP adapter, set `maxRedirects: 0` to disable following redirects; this option
does not provide redirect protection for the Fetch adapter.
