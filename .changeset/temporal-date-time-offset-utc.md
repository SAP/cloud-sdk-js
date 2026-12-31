---
'@sap-cloud-sdk/temporal-de-serializers': patch
---

[Fixed Issue] Convert `Temporal.ZonedDateTime` values to UTC when serializing them to `Edm.DateTimeOffset` in OData v4. Previously, the time zone offset was dropped, so that values in other time zones were sent as a different point in time.
