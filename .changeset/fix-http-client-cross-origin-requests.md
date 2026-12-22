---
'@sap-cloud-sdk/http-client': major
---

[Fixed Issue] Reject requests whose effective origin differs from the destination's origin to
prevent request URL overrides from exposing destination credentials or forwarded user JWTs.
Validation accounts for Axios URL resolution and middleware changes, including default and custom
CSRF token fetching. Relative paths and same-origin absolute URLs or `baseURL` overrides remain supported.

**Breaking change:** `executeHttpRequest()` and `executeHttpRequestWithOrigin()` now reject
cross-origin `url` and `baseURL` overrides, including overrides made through middleware.
Cross-origin custom endpoints configured with `csrf({ url })` are also rejected.
Request-level Unix socket paths and proxy overrides to an unrelated endpoint are rejected,
including changes made by middleware during main requests or CSRF fetching. Destination-configured
proxies, equivalent proxy endpoints, and `proxy: false` remain supported. Origin
comparison includes the scheme, hostname, and effective port. Calls that previously used these
overrides to reach another server will fail instead of forwarding destination credentials.

**Migration:** configure a destination for the intended server with its appropriate authentication,
and pass the request path to that destination. Do not reuse the original server's credentials for
an unrelated host. Same-origin endpoint customization does not require this migration.

For a separate CSRF token service, fetch the token using that service's own destination, then provide
the token explicitly and disable automatic CSRF fetching for the business request. This requires
the target system to support that token exchange. Same-origin custom CSRF endpoints remain supported.

Redirect handling is unchanged by this fix.

Custom adapters, transports, agents, and networking middleware remain trusted application code.
They receive credential-bearing request configurations and must honor the destination boundary;
the SDK cannot constrain arbitrary networking performed by these extensions.
