---
'@sap-cloud-sdk/http-client': patch
---

[Fixed Issue] Do not log request headers (e.g. `Authorization`, `Proxy-Authorization`) or query parameters when fetching a CSRF token fails. The warning now only contains the method, the URL without query and the response status or error message.
