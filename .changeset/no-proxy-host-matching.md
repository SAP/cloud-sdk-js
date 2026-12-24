---
'@sap-cloud-sdk/connectivity': patch
---

[Fixed Issue] Match `no_proxy`/`NO_PROXY` entries against the destination host instead of the full destination URL. Entries can be `*`, host names with an optional port, domains (`.example.com`, `*.example.com` or `example.com`, which also match subdomains) or URLs. Previously, only an entry equal to the full destination URL bypassed the proxy, and wildcards were not supported although the documentation describes them.
